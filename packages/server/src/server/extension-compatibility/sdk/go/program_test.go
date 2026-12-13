package sdk

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"io"
	"strings"
	"testing"
	"time"
)

func TestOriginalFramesAndExactParameters(t *testing.T) {
	var output bytes.Buffer
	p := Program{ID: "example", Version: "1.0.0", Methods: map[string]Handler{"ui.render": func(_ context.Context, raw json.RawMessage) (any, error) {
		return map[string]any{"sections": []any{}, "state": string(raw)}, nil
	}}}
	err := Serve(context.Background(), p, strings.NewReader("{\"id\":\"1\",\"method\":\"initialize\",\"params\":{\"protocol\":1}}\n{\"id\":\"2\",\"method\":\"ui.render\",\"params\":{\"integer\":9223372036854775807}}\n"), &output)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(output.String(), "9223372036854775807") || !strings.Contains(output.String(), "\"id\":\"2\"") {
		t.Fatal(output.String())
	}
}
func TestReverseCall(t *testing.T) {
	in, input := io.Pipe()
	output, out := io.Pipe()
	done := make(chan error, 1)
	p := Program{ID: "example", Version: "1.0.0", Methods: map[string]Handler{
		"secrets.resolve": func(ctx context.Context, _ json.RawMessage) (any, error) {
			var result map[string]string
			err := HubFromContext(ctx).Call(ctx, "host.call", map[string]string{"contribution": "secret_providers:secret"}, &result)
			return result, err
		},
	}}
	go func() { done <- Serve(context.Background(), p, in, out) }()
	defer input.Close()
	defer output.Close()
	r := bufio.NewReader(output)
	input.Write([]byte("{\"id\":\"1\",\"method\":\"initialize\",\"params\":{\"protocol\":1}}\n"))
	r.ReadString('\n')
	input.Write([]byte("{\"id\":\"2\",\"method\":\"secrets.resolve\",\"params\":{}}\n"))
	line, err := r.ReadString('\n')
	if err != nil {
		t.Fatal(err)
	}
	var frame struct {
		ID     string `json:"id"`
		Method string `json:"method"`
	}
	json.Unmarshal([]byte(line), &frame)
	if frame.Method != "host.call" {
		t.Fatal(line)
	}
	input.Write([]byte("{\"id\":\"" + frame.ID + "\",\"result\":{\"value\":\"secret\"}}\n"))
	line, err = r.ReadString('\n')
	if err != nil || !strings.Contains(line, "secret") {
		t.Fatal(line, err)
	}
	input.Close()
	select {
	case err := <-done:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(time.Second):
		t.Fatal("Serve did not stop")
	}
}
func TestCancellationWhileHandlerRuns(t *testing.T) {
	in, input := io.Pipe()
	output, out := io.Pipe()
	done := make(chan error, 1)
	started := make(chan struct{})
	canceled := make(chan struct{})
	p := Program{ID: "example", Version: "1.0.0", Methods: map[string]Handler{
		"shortcut.run": func(ctx context.Context, _ json.RawMessage) (any, error) {
			close(started)
			<-ctx.Done()
			close(canceled)
			return nil, ctx.Err()
		},
	}}
	go func() { done <- Serve(context.Background(), p, in, out) }()
	defer input.Close()
	defer output.Close()
	r := bufio.NewReader(output)
	read := func() string {
		line := make(chan string, 1)
		go func() { v, _ := r.ReadString('\n'); line <- v }()
		select {
		case v := <-line:
			return v
		case <-time.After(time.Second):
			t.Fatal("reply timed out")
			return ""
		}
	}
	input.Write([]byte("{\"id\":\"1\",\"method\":\"initialize\",\"params\":{\"protocol\":1}}\n"))
	if !strings.Contains(read(), "\"protocol\":1") {
		t.Fatal("initialization failed")
	}
	input.Write([]byte("{\"id\":\"2\",\"method\":\"shortcut.run\",\"params\":{}}\n"))
	select {
	case <-started:
	case <-time.After(time.Second):
		t.Fatal("handler did not start")
	}
	input.Write([]byte("{\"event\":\"rpc.cancel\",\"params\":{\"id\":\"2\"}}\n"))
	select {
	case <-canceled:
	case <-time.After(time.Second):
		t.Fatal("handler was not canceled")
	}
	if line := read(); !strings.Contains(line, "\"id\":\"2\"") || !strings.Contains(line, "\"error\"") {
		t.Fatal(line)
	}
	input.Close()
	select {
	case err := <-done:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(time.Second):
		t.Fatal("Serve did not stop")
	}
}
