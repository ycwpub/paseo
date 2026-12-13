// Adapted from Persona internal/passwordpake and hub/password_login, MIT.
// The OPAQUE protocol itself is github.com/bytemare/opaque v0.18.0 (RFC 9807).
package passwordpake

import (
	"bytes"
	"errors"
	"github.com/bytemare/opaque"
)

const Suite = "opaque-ristretto255-sha512-argon2id-v1"

func configuration() *opaque.Configuration {
	c := opaque.DefaultConfiguration()
	c.Context = []byte("persona/client-password-login/v1")
	return c
}

// Keys are provisioned by the owner; records are created by the library's
// registration exchange, never by hashing passwords in application code.
func Begin(keys, record, credentialID, ke1Bytes []byte, serverIdentity string) (ke2Bytes, state []byte, err error) {
	c := configuration()
	k, err := c.DecodeServerKeyMaterial(keys)
	if err != nil {
		return nil, nil, err
	}
	if !bytes.Equal(k.Identity, []byte(serverIdentity)) {
		return nil, nil, errors.New("server key identity mismatch")
	}
	s, err := c.Server()
	if err != nil {
		return nil, nil, err
	}
	if err = s.SetKeyMaterial(k); err != nil {
		return nil, nil, err
	}
	ke1, err := s.Deserialize.KE1(ke1Bytes)
	if err != nil {
		return nil, nil, err
	}
	r, err := s.Deserialize.RegistrationRecord(record)
	if err != nil {
		return nil, nil, err
	}
	ke2, output, err := s.GenerateKE2(ke1, &opaque.ClientRecord{
		CredentialIdentifier: credentialID, ClientIdentity: []byte("persona-client"), RegistrationRecord: r,
	})
	if err != nil {
		return nil, nil, err
	}
	return ke2.Serialize(), output.ClientMAC, nil
}

func Finish(ke3Bytes, state []byte) error {
	s, err := configuration().Server()
	if err != nil {
		return err
	}
	ke3, err := s.Deserialize.KE3(ke3Bytes)
	if err != nil {
		return err
	}
	return s.LoginFinish(ke3, state)
}
