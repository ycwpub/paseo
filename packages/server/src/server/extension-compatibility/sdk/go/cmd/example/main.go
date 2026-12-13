package main

import (
	"context"
	"encoding/json"
	"os"
	sdk "paseo.persona/sdk"
)

func main() {
	err := sdk.Serve(context.Background(), sdk.Program{ID: "example", Version: "1.0.0", Methods: map[string]sdk.Handler{"ui.render": func(_ context.Context, _ json.RawMessage) (any, error) {
		return map[string]any{"sections": []any{}}, nil
	}}}, os.Stdin, os.Stdout)
	if err != nil {
		os.Exit(1)
	}
}
