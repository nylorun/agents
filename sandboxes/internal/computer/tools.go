package computer

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
)

// Programmatic tool calling: a command started with `tools: true` may call the agent's tools from
// its code. The agent serves a loopback listener (the bridge) where the command's programs post a
// call with the command's token; the call waits there. The harness learns of it from the
// command's next running answer (`calls`, the calls after the `seen` it sent), runs it as it runs
// a call the model makes (tool policy, the journal, the Tool Gate) and posts its answer to
// `POST /v1/exec/{id}/calls/{seq}`, which the waiting program then gets. When the command ends,
// its waiting calls fail and its token stops working.

// ToolsEnv are the variables a command started with `tools: true` gets: where the bridge is, the
// command's token, and the clients on PATH, PYTHONPATH and NODE_PATH.
const (
	ToolsURLVar   = "NYLO_TOOLS_URL"
	ToolsTokenVar = "NYLO_TOOLS_TOKEN"
)

// Call is one tool call a command's program made, as a running answer lists it.
type Call struct {
	Seq int `json:"seq"`
	// Name is the tool's name as the model knows it; or Server and Tool name it by its identity.
	Name   string          `json:"name,omitempty"`
	Server string          `json:"server,omitempty"`
	Tool   string          `json:"tool,omitempty"`
	Input  json.RawMessage `json:"input"`
}

// CallAnswer is what the harness answers a call: its output, or why it failed.
type CallAnswer struct {
	Output json.RawMessage `json:"output,omitempty"`
	Error  *CallError      `json:"error,omitempty"`
}

// CallError is a failed call: a code the client raises with, and a message for the program.
type CallError struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

type toolCall struct {
	Call
	answer   chan CallAnswer
	answered bool
}

// Bridge is the loopback listener programs call tools through, started with the first command
// that asks for it. ClientsDir is where the clients are (the agent's own folder, /nylo): its bin,
// python and node folders.
type Bridge struct {
	ClientsDir string

	once     sync.Once
	url      string
	startErr error
	commands *Commands
}

// env is what a command with tools gets on top of its own environment.
func (b *Bridge) env(token string) (map[string]string, error) {
	b.once.Do(func() {
		listener, err := net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			b.startErr = err
			return
		}
		b.url = "http://" + listener.Addr().String()
		// No timeouts: a call waits as long as its tool takes.
		go func() { _ = (&http.Server{Handler: http.HandlerFunc(b.serve)}).Serve(listener) }()
	})
	if b.startErr != nil {
		return nil, b.startErr
	}
	out := map[string]string{ToolsURLVar: b.url, ToolsTokenVar: token}
	if b.ClientsDir != "" {
		out["PATH"] = filepath.Join(b.ClientsDir, "bin")
		out["PYTHONPATH"] = filepath.Join(b.ClientsDir, "python")
		out["NODE_PATH"] = filepath.Join(b.ClientsDir, "node")
	}
	return out, nil
}

// withTools layers a command's tools variables on env: PATH gains the clients' folder last, so a
// command's own `tools` wins; PYTHONPATH and NODE_PATH gain theirs first.
func withTools(env, tools map[string]string) {
	for k, v := range tools {
		existing := env[k]
		switch {
		case existing == "" || (k != "PATH" && k != "PYTHONPATH" && k != "NODE_PATH"):
			env[k] = v
		case k == "PATH":
			env[k] = existing + string(os.PathListSeparator) + v
		default:
			env[k] = v + string(os.PathListSeparator) + existing
		}
	}
}

func newToken() string {
	raw := make([]byte, 24)
	_, _ = rand.Read(raw)
	return hex.EncodeToString(raw)
}

// serve answers POST /call: {name} or {server, tool}, and input, with the command's token as a
// bearer token. It waits for the harness's answer.
func (b *Bridge) serve(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost || r.URL.Path != "/call" {
		fail(w, http.StatusNotFound, "not_found", "No route "+r.Method+" "+r.URL.Path)
		return
	}
	token, _ := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
	raw, err := io.ReadAll(r.Body)
	if err != nil {
		fail(w, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	var body struct {
		Name   string          `json:"name"`
		Server string          `json:"server"`
		Tool   string          `json:"tool"`
		Input  json.RawMessage `json:"input"`
	}
	if err := json.Unmarshal(raw, &body); err != nil {
		fail(w, http.StatusBadRequest, "invalid_request", "The call is not JSON: "+err.Error())
		return
	}
	if body.Name == "" && (body.Server == "" || body.Tool == "") {
		fail(w, http.StatusBadRequest, "invalid_request", "Name the tool: name, or server and tool")
		return
	}
	input := body.Input
	if len(input) == 0 || string(input) == "null" {
		input = json.RawMessage("{}")
	}
	if input[0] != '{' {
		fail(w, http.StatusBadRequest, "invalid_request", "input must be a JSON object")
		return
	}
	answer, err := b.commands.call(token, Call{Name: body.Name, Server: body.Server, Tool: body.Tool, Input: input}, r.Context().Done())
	if err != nil {
		var f *failure
		if errors.As(err, &f) {
			fail(w, f.status, f.code, f.message)
			return
		}
		fail(w, http.StatusInternalServerError, "computer_error", err.Error())
		return
	}
	send(w, http.StatusOK, answer)
}

// call adds a call to the command whose token it is, and waits for its answer.
func (c *Commands) call(token string, call Call, gone <-chan struct{}) (CallAnswer, error) {
	c.mu.Lock()
	cmd := c.tokens[token]
	if token == "" || cmd == nil {
		c.mu.Unlock()
		return CallAnswer{}, &failure{http.StatusUnauthorized, "unauthorized", "This token is no running command's: call tools from the command that was given it"}
	}
	call.Seq = len(cmd.calls) + 1
	pending := &toolCall{Call: call, answer: make(chan CallAnswer, 1)}
	cmd.calls = append(cmd.calls, pending)
	close(cmd.changed)
	cmd.changed = make(chan struct{})
	c.mu.Unlock()
	select {
	case answer := <-pending.answer:
		return answer, nil
	case <-gone:
		return CallAnswer{}, errors.New("the program stopped waiting")
	}
}

// Answer delivers the harness's answer to call seq of command id. Answering a call again changes
// nothing. False when the computer doesn't know the command or the call.
func (c *Commands) Answer(id string, seq int, answer CallAnswer) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	cmd, ok := c.commands[id]
	if !ok || seq < 1 || seq > len(cmd.calls) {
		return false
	}
	call := cmd.calls[seq-1]
	if !call.answered {
		call.answered = true
		call.answer <- answer
	}
	return true
}

// pendingAfter is the command's unanswered calls after seen; the caller holds mu.
func (cmd *command) pendingAfter(seen int) []Call {
	var out []Call
	for _, call := range cmd.calls {
		if call.Seq > seen && !call.answered {
			out = append(out, call.Call)
		}
	}
	return out
}

// endCalls fails the calls still waiting when a command ends; the caller holds mu.
func (cmd *command) endCalls() {
	for _, call := range cmd.calls {
		if !call.answered {
			call.answered = true
			call.answer <- CallAnswer{Error: &CallError{Code: "command_ended", Message: "The command that made this call ended before it was answered"}}
		}
	}
}
