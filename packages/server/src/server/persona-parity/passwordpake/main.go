package main

import (
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"runtime/debug"

	"paseo.local/passwordpake"
)

type request struct {
	Operation      string `json:"operation"`
	Keys           string `json:"keys"`
	Record         string `json:"record"`
	CredentialID   string `json:"credentialId"`
	Message        string `json:"message"`
	State          string `json:"state"`
	ServerIdentity string `json:"serverIdentity"`
	ClientIdentity string `json:"clientIdentity"`
}

func run(input io.Reader, output io.Writer) error {
	decoder := json.NewDecoder(io.LimitReader(input, 131073))
	decoder.DisallowUnknownFields()
	var r request
	if err := decoder.Decode(&r); err != nil {
		return err
	}
	var trailing any
	if decoder.Decode(&trailing) != io.EOF {
		return fmt.Errorf("trailing input denied")
	}
	if r.Operation == "info" {
		info, ok := debug.ReadBuildInfo()
		if !ok {
			return fmt.Errorf("build information unavailable")
		}
		for _, dependency := range info.Deps {
			if dependency.Path == "github.com/bytemare/opaque" && dependency.Version == "v0.18.0" && dependency.Replace == nil {
				return json.NewEncoder(output).Encode(map[string]string{"library": dependency.Path + "@" + dependency.Version, "suite": passwordpake.Suite})
			}
		}
		return fmt.Errorf("vetted library unavailable")
	}
	message, err := base64.StdEncoding.Strict().DecodeString(r.Message)
	if err != nil || len(message) > 24576 {
		return fmt.Errorf("message denied")
	}
	switch r.Operation {
	case "begin":
		if r.ClientIdentity != "persona-client" {
			return fmt.Errorf("client identity denied")
		}
		keys, err := base64.StdEncoding.Strict().DecodeString(r.Keys)
		if err != nil {
			return err
		}
		record, err := base64.StdEncoding.Strict().DecodeString(r.Record)
		if err != nil {
			return err
		}
		response, state, err := passwordpake.Begin(keys, record, []byte(r.CredentialID), message, r.ServerIdentity)
		if err != nil {
			return err
		}
		return json.NewEncoder(output).Encode(map[string]string{"message": base64.StdEncoding.EncodeToString(response), "state": base64.StdEncoding.EncodeToString(state)})
	case "finish":
		state, err := base64.StdEncoding.Strict().DecodeString(r.State)
		if err != nil {
			return err
		}
		return json.NewEncoder(output).Encode(passwordpake.Finish(message, state) == nil)
	default:
		return fmt.Errorf("operation denied")
	}
}

func main() {
	if run(os.Stdin, os.Stdout) != nil {
		os.Exit(1)
	}
}
