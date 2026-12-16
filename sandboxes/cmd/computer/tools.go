package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
)

const toolsUsage = `usage: tools call NAME [INPUT]
  Calls the agent's tool NAME (as the model knows it, e.g. linear__list_issues) with INPUT, a JSON
  object (default {}; - reads it from stdin), and prints its output as JSON. Run it from a command
  the agent started; the tool's error goes to stderr with exit status 1.`

// toolsCommand is `computer tools …`, the CLI client of the tools bridge (`/nylo/bin/tools`).
func toolsCommand(args []string, stdin io.Reader, stdout, stderr io.Writer, getenv func(string) string) int {
	if len(args) < 2 || len(args) > 3 || args[0] != "call" {
		fmt.Fprintln(stderr, toolsUsage)
		return 2
	}
	url, token := getenv("NYLO_TOOLS_URL"), getenv("NYLO_TOOLS_TOKEN")
	if url == "" || token == "" {
		fmt.Fprintln(stderr, "tools: this command can't call tools (no NYLO_TOOLS_URL): calling tools from code is off for this agent, or its computer is older; call the tool directly")
		return 1
	}
	input := []byte("{}")
	if len(args) == 3 {
		input = []byte(args[2])
		if args[2] == "-" {
			read, err := io.ReadAll(stdin)
			if err != nil {
				fmt.Fprintln(stderr, "tools:", err)
				return 1
			}
			input = read
		}
	}
	var object map[string]any
	if err := json.Unmarshal(input, &object); err != nil || object == nil {
		fmt.Fprintln(stderr, "tools: INPUT must be a JSON object")
		return 2
	}
	body, _ := json.Marshal(map[string]any{"name": args[1], "input": json.RawMessage(input)})
	req, _ := http.NewRequest(http.MethodPost, strings.TrimSuffix(url, "/")+"/call", bytes.NewReader(body))
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Content-Type", "application/json")
	// The bridge is on loopback: never through a proxy.
	client := &http.Client{Transport: &http.Transport{Proxy: nil}}
	res, err := client.Do(req)
	if err != nil {
		fmt.Fprintln(stderr, "tools:", err)
		return 1
	}
	defer res.Body.Close()
	var answer struct {
		Output json.RawMessage `json:"output"`
		Error  *struct {
			Code    string `json:"code"`
			Message string `json:"message"`
		} `json:"error"`
	}
	if err := json.NewDecoder(res.Body).Decode(&answer); err != nil {
		fmt.Fprintf(stderr, "tools: the bridge answered %d\n", res.StatusCode)
		return 1
	}
	if answer.Error != nil {
		fmt.Fprintf(stderr, "tools: %s: %s\n", answer.Error.Code, answer.Error.Message)
		return 1
	}
	fmt.Fprintln(stdout, string(answer.Output))
	return 0
}
