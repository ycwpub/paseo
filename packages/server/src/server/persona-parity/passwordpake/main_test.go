package main

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"testing"

	"github.com/bytemare/opaque"
)

func TestPinnedOpaqueExchange(t *testing.T) {
	c := opaque.DefaultConfiguration()
	c.Context = []byte("persona/client-password-login/v1")
	private, public := c.KeyGen()
	keys := &opaque.ServerKeyMaterial{Identity: []byte("persona-hub:hub"), PrivateKey: private, PublicKeyBytes: public.Encode(), OPRFGlobalSeed: c.GenerateOPRFSeed()}
	server, err := c.Server()
	if err != nil {
		t.Fatal(err)
	}
	if err := server.SetKeyMaterial(keys); err != nil {
		t.Fatal(err)
	}
	client, err := c.Client()
	if err != nil {
		t.Fatal(err)
	}
	registration, err := client.RegistrationInit([]byte("correct password"))
	if err != nil {
		t.Fatal(err)
	}
	response, err := server.RegistrationResponse(registration, []byte("credential"), nil)
	if err != nil {
		t.Fatal(err)
	}
	record, _, err := client.RegistrationFinalize(response, []byte("persona-client"), keys.Identity)
	if err != nil {
		t.Fatal(err)
	}
	encode := base64.StdEncoding.EncodeToString
	for _, password := range []string{"correct password", "wrong password"} {
		login, err := c.Client()
		if err != nil {
			t.Fatal(err)
		}
		ke1, err := login.GenerateKE1([]byte(password))
		if err != nil {
			t.Fatal(err)
		}
		input, _ := json.Marshal(request{Operation: "begin", Keys: encode(keys.Encode()), Record: encode(record.Serialize()), CredentialID: "credential", Message: encode(ke1.Serialize()), ServerIdentity: string(keys.Identity), ClientIdentity: "persona-client"})
		var output bytes.Buffer
		if err := run(bytes.NewReader(input), &output); err != nil {
			t.Fatal(err)
		}
		var begin struct {
			Message string
			State   string
		}
		if err := json.Unmarshal(output.Bytes(), &begin); err != nil {
			t.Fatal(err)
		}
		message, err := base64.StdEncoding.DecodeString(begin.Message)
		if err != nil {
			t.Fatal(err)
		}
		ke2, err := login.Deserialize.KE2(message)
		if err != nil {
			t.Fatal(err)
		}
		ke3, _, _, err := login.GenerateKE3(ke2, []byte("persona-client"), keys.Identity)
		if password == "wrong password" {
			if err == nil {
				t.Fatal("wrong password accepted")
			}
			continue
		}
		if err != nil {
			t.Fatal(err)
		}
		finish, _ := json.Marshal(request{Operation: "finish", Message: encode(ke3.Serialize()), State: begin.State})
		output.Reset()
		if err := run(bytes.NewReader(finish), &output); err != nil {
			t.Fatal(err)
		}
		if output.String() != "true\n" {
			t.Fatal("valid exchange rejected")
		}
		bad, _ := json.Marshal(request{Operation: "finish", Message: encode(make([]byte, 64)), State: begin.State})
		output.Reset()
		if err := run(bytes.NewReader(bad), &output); err != nil {
			t.Fatal(err)
		}
		if output.String() != "false\n" {
			t.Fatal("invalid proof accepted")
		}
	}
}

func TestMalformedFrames(t *testing.T) {
	for _, input := range []string{`{"operation":"begin","unknown":true}`, `{"operation":"begin"} {}`, `{"operation":"finish","message":"not base64"}`} {
		if run(bytes.NewBufferString(input), &bytes.Buffer{}) == nil {
			t.Fatal("malformed input accepted")
		}
	}
}
