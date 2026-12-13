// Persona process protocol adaptation. MIT nwverse 2026; see ../../NOTICE.md.
package sdk

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"sync"
	"time"
)

type Handler func(context.Context, json.RawMessage) (any, error)
type Program struct {
	ID       string
	Version  string
	Manifest json.RawMessage
	Init     Handler
	Methods  map[string]Handler
}
type Frame struct {
	ID     string          `json:"id,omitempty"`
	Method string          `json:"method,omitempty"`
	Event  string          `json:"event,omitempty"`
	Params json.RawMessage `json:"params,omitempty"`
	Result any             `json:"result,omitempty"`
	Error  any             `json:"error,omitempty"`
}
type hubKey struct{}
type response struct {
	Result json.RawMessage `json:"result"`
	Error  json.RawMessage `json:"error"`
}
type Hub struct {
	mu      sync.Mutex
	writeMu sync.Mutex
	output  io.Writer
	next    uint64
	pending map[string]chan response
}

func HubFromContext(ctx context.Context) *Hub { h, _ := ctx.Value(hubKey{}).(*Hub); return h }
func (h *Hub) send(f Frame) error {
	b, err := json.Marshal(f)
	if err != nil {
		return err
	}
	if len(b) > 1<<20 {
		return errors.New("frame too large")
	}
	h.writeMu.Lock()
	defer h.writeMu.Unlock()
	_, err = h.output.Write(append(b, '\n'))
	return err
}
func (h *Hub) Notify(event string, params any) error {
	if h == nil || event == "" {
		return errors.New("no hub")
	}
	b, err := json.Marshal(params)
	if err != nil {
		return err
	}
	return h.send(Frame{Event: event, Params: b})
}
func (h *Hub) Call(ctx context.Context, method string, params, out any) error {
	if h == nil || method == "" {
		return errors.New("no hub")
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	b, err := json.Marshal(params)
	if err != nil {
		return err
	}
	h.mu.Lock()
	if len(h.pending) >= 64 {
		h.mu.Unlock()
		return errors.New("hub backpressure")
	}
	h.next++
	id := fmt.Sprintf("host-%d", h.next)
	ch := make(chan response, 1)
	h.pending[id] = ch
	h.mu.Unlock()
	defer func() { h.mu.Lock(); delete(h.pending, id); h.mu.Unlock() }()
	if err = h.send(Frame{ID: id, Method: method, Params: b}); err != nil {
		return err
	}
	select {
	case <-ctx.Done():
		return ctx.Err()
	case r := <-ch:
		if len(r.Error) > 0 && string(r.Error) != "null" {
			return errors.New("host operation failed")
		}
		if len(r.Result) == 0 {
			return errors.New("malformed host reply")
		}
		if out != nil {
			return json.Unmarshal(r.Result, out)
		}
		return nil
	}
}

// The input reader stays live for reverse calls and rpc.cancel while handlers run.
// Handlers retain raw JSON parameters so original integers are not rounded.
func Serve(parent context.Context, p Program, input io.Reader, output io.Writer) error {
	ctx, cancel := context.WithCancel(parent)
	defer cancel()
	h := &Hub{output: output, pending: map[string]chan response{}}
	ctx = context.WithValue(ctx, hubKey{}, h)
	var mu sync.Mutex
	var wg sync.WaitGroup
	var initOnce sync.Once
	var initErr error
	var contributes any
	initDone := make(chan struct{})
	initStarted := false
	requests := map[string]context.CancelFunc{}
	defer func() { cancel(); wg.Wait() }()
	scanner := bufio.NewScanner(input)
	scanner.Buffer(make([]byte, 4096), 1<<20)
	for scanner.Scan() {
		if err := ctx.Err(); err != nil {
			return err
		}
		var f Frame
		if err := json.Unmarshal(scanner.Bytes(), &f); err != nil {
			return err
		}
		if len(f.ID) > 128 || len(f.Method) > 128 || len(f.Event) > 128 {
			return errors.New("frame fields too large")
		}
		if f.Event == "rpc.cancel" {
			var value struct {
				ID string `json:"id"`
			}
			if json.Unmarshal(f.Params, &value) == nil {
				mu.Lock()
				stop := requests[value.ID]
				mu.Unlock()
				if stop != nil {
					stop()
				}
			}
			continue
		}
		if f.ID == "" {
			continue
		}
		if f.Method == "" {
			var r response
			if err := json.Unmarshal(scanner.Bytes(), &r); err != nil {
				return err
			}
			h.mu.Lock()
			ch := h.pending[f.ID]
			h.mu.Unlock()
			if ch != nil {
				select {
				case ch <- r:
				default:
				}
			}
			continue
		}
		mu.Lock()
		if len(requests) >= 32 || requests[f.ID] != nil {
			mu.Unlock()
			return errors.New("request backpressure or duplicate ID")
		}
		requestCtx, stop := context.WithCancel(ctx)
		requests[f.ID] = stop
		if f.Method == "initialize" {
			initStarted = true
		}
		ready := initStarted
		mu.Unlock()
		wg.Add(1)
		go func(f Frame, ready bool) {
			defer wg.Done()
			defer stop()
			defer func() { mu.Lock(); delete(requests, f.ID); mu.Unlock() }()
			var result any
			var err error
			switch f.Method {
			case "initialize":
				initOnce.Do(func() {
					defer close(initDone)
					var in struct {
						Protocol int `json:"protocol"`
					}
					initErr = json.Unmarshal(f.Params, &in)
					if initErr == nil && in.Protocol != 1 {
						initErr = errors.New("wrong protocol")
					}
					if initErr == nil && p.Init != nil {
						contributes, initErr = p.Init(requestCtx, f.Params)
					}
				})
				<-initDone
				err = initErr
				result = map[string]any{"protocol": 1, "id": p.ID, "version": p.Version}
				if contributes != nil {
					result.(map[string]any)["contributes"] = contributes
				}
			case "manifest":
				result = p.Manifest
			case "ping":
				result = map[string]any{}
			default:
				if !ready {
					err = errors.New("not initialized")
				} else {
					<-initDone
					err = initErr
					if err == nil {
						if handler := p.Methods[f.Method]; handler != nil {
							result, err = handler(requestCtx, f.Params)
						} else {
							err = errors.New("unknown method")
						}
					}
				}
			}
			reply := Frame{ID: f.ID, Result: result}
			if result == nil {
				reply.Result = map[string]any{}
			}
			if err != nil {
				reply.Result = nil
				reply.Error = map[string]string{"code": "failed", "message": "Program operation failed"}
			}
			if h.send(reply) != nil {
				cancel()
			}
		}(f, ready)
	}
	return scanner.Err()
}
