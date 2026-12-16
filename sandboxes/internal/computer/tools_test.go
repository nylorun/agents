package computer

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"
)

// A program's call waits at the bridge, shows in the command's running answer after `seen`, and
// gets the answer the harness posts; the command's token stops working when it ends.
func TestToolCallsRoundTrip(t *testing.T) {
	type got struct {
		status int
		body   string
	}
	results := make(chan got, 2)
	var token, url string
	release := make(chan struct{})
	commands := NewCommands(func(req ExecRequest, _ <-chan struct{}) (Result, error) {
		url, token = req.tools[ToolsURLVar], req.tools[ToolsTokenVar]
		for _, input := range []string{`{"n":1}`, `{"n":2}`} {
			status, body := post(url+"/call", token, `{"name":"linear__list_issues","input":`+input+`}`)
			results <- got{status, body}
		}
		<-release
		return Result{Stdout: "ok"}, nil
	}, time.Now)
	commands.bridge = &Bridge{ClientsDir: "/nylo", commands: commands}

	answer := commands.Start("c", ExecRequest{Tools: true}, 5*time.Second, 0)
	if answer.State != "running" || len(answer.Calls) != 1 || answer.Calls[0].Seq != 1 || answer.Calls[0].Name != "linear__list_issues" || string(answer.Calls[0].Input) != `{"n":1}` {
		t.Fatalf("first answer: %+v", answer)
	}
	// Seen, it is not listed again: the attach waits for the next.
	if !commands.Answer("c", 1, CallAnswer{Output: json.RawMessage(`{"issues":[]}`)}) {
		t.Fatal("call 1 unknown")
	}
	if r := <-results; r.status != 200 || r.body != `{"output":{"issues":[]}}` {
		t.Fatalf("call 1: %+v", r)
	}
	answer, _ = commands.Attach("c", 5*time.Second, 1)
	if answer.State != "running" || len(answer.Calls) != 1 || answer.Calls[0].Seq != 2 {
		t.Fatalf("second answer: %+v", answer)
	}
	commands.Answer("c", 2, CallAnswer{Error: &CallError{Code: "tool.denied", Message: "no"}})
	commands.Answer("c", 2, CallAnswer{Output: json.RawMessage(`1`)}) // a second answer changes nothing
	if r := <-results; !strings.Contains(r.body, `"tool.denied"`) {
		t.Fatalf("call 2: %+v", r)
	}
	close(release)
	if answer := commands.Start("c", ExecRequest{}, 5*time.Second, 2); answer.State != "done" {
		t.Fatalf("end: %+v", answer)
	}
	if status, _ := post(url+"/call", token, `{"name":"x"}`); status != http.StatusUnauthorized {
		t.Fatalf("an ended command's token: %d", status)
	}
}

func TestToolsVariablesJoinThePaths(t *testing.T) {
	env := map[string]string{"PATH": "/usr/bin", "PYTHONPATH": "/mine"}
	withTools(env, map[string]string{"PATH": "/nylo/bin", "PYTHONPATH": "/nylo/python", "NODE_PATH": "/nylo/node", ToolsTokenVar: "t"})
	want := map[string]string{"PATH": "/usr/bin:/nylo/bin", "PYTHONPATH": "/nylo/python:/mine", "NODE_PATH": "/nylo/node", ToolsTokenVar: "t"}
	for k, v := range want {
		if env[k] != v {
			t.Errorf("%s = %q, want %q", k, env[k], v)
		}
	}
}

func post(url, token, body string) (int, string) {
	req, _ := http.NewRequest(http.MethodPost, url, bytes.NewReader([]byte(body)))
	req.Header.Set("Authorization", "Bearer "+token)
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		return 0, err.Error()
	}
	defer res.Body.Close()
	raw, _ := io.ReadAll(res.Body)
	return res.StatusCode, string(raw)
}
