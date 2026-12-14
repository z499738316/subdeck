package main

import (
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"strings"
	"testing"
)

func newTestKeyPair(t *testing.T) (ed25519.PublicKey, ed25519.PrivateKey) {
	t.Helper()
	publicKey, privateKey, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	return publicKey, privateKey
}

func setEmbeddedPublicKey(t *testing.T, publicKey ed25519.PublicKey) {
	t.Helper()
	old := embeddedPublicKeyB64
	embeddedPublicKeyB64 = base64.StdEncoding.EncodeToString(publicKey)
	t.Cleanup(func() {
		embeddedPublicKeyB64 = old
	})
}

func TestVerifyUpgradeSignatureValid(t *testing.T) {
	publicKey, privateKey := newTestKeyPair(t)
	setEmbeddedPublicKey(t, publicKey)
	data := []byte("binary bytes")
	signature := base64.StdEncoding.EncodeToString(ed25519.Sign(privateKey, data))
	if err := verifyUpgradeSignature(data, signature); err != nil {
		t.Fatalf("unexpected error: %s", err.code)
	}
}

func TestVerifyUpgradeSignatureRejects(t *testing.T) {
	publicKey, privateKey := newTestKeyPair(t)
	setEmbeddedPublicKey(t, publicKey)
	data := []byte("binary bytes")
	validSignature := ed25519.Sign(privateKey, data)

	cases := map[string]string{
		"empty":            "",
		"whitespace":       base64.StdEncoding.EncodeToString(validSignature) + "\n",
		"space inside":     " " + base64.StdEncoding.EncodeToString(validSignature),
		"invalid chars":    strings.Repeat("*", 88),
		"truncated":        base64.StdEncoding.EncodeToString(validSignature[:63]),
		"extra byte":       base64.StdEncoding.EncodeToString(append(validSignature, 0x00)),
		"missing padding":  strings.TrimRight(base64.StdEncoding.EncodeToString(validSignature), "="),
		"non-zero padding": base64.StdEncoding.EncodeToString(validSignature[:63]) + "B=",
	}
	for name, signature := range cases {
		err := verifyUpgradeSignature(data, signature)
		if err == nil || err.code != upgradeErrorSignatureInvalid {
			t.Fatalf("%s: expected signature_invalid, got %v", name, err)
		}
	}

	wrongData := []byte("binary bytez")
	if err := verifyUpgradeSignature(wrongData, base64.StdEncoding.EncodeToString(validSignature)); err == nil {
		t.Fatal("signature must not verify over different bytes")
	}
}

func TestVerifyUpgradeSignatureRejectsWrongKey(t *testing.T) {
	_, privateKey := newTestKeyPair(t)
	otherPublicKey, _ := newTestKeyPair(t)
	setEmbeddedPublicKey(t, otherPublicKey)
	data := []byte("binary bytes")
	signature := base64.StdEncoding.EncodeToString(ed25519.Sign(privateKey, data))
	if err := verifyUpgradeSignature(data, signature); err == nil || err.code != upgradeErrorSignatureInvalid {
		t.Fatalf("expected signature_invalid, got %v", err)
	}
}

func TestVerifyUpgradeSignatureRejectsBadPublicKey(t *testing.T) {
	_, privateKey := newTestKeyPair(t)
	data := []byte("binary bytes")
	signature := base64.StdEncoding.EncodeToString(ed25519.Sign(privateKey, data))
	for name, key := range map[string]string{
		"empty":     "",
		"too short": base64.StdEncoding.EncodeToString(make([]byte, 31)),
		"too long":  base64.StdEncoding.EncodeToString(make([]byte, 33)),
		"not b64":   "!!!",
	} {
		old := embeddedPublicKeyB64
		embeddedPublicKeyB64 = key
		err := verifyUpgradeSignature(data, signature)
		embeddedPublicKeyB64 = old
		if err == nil || err.code != upgradeErrorSignatureInvalid {
			t.Fatalf("%s: expected signature_invalid, got %v", name, err)
		}
	}
}

func TestDecodeStrictBase64(t *testing.T) {
	if _, ok := decodeStrictBase64(""); ok {
		t.Fatal("empty must fail")
	}
	if _, ok := decodeStrictBase64("aGVsbG8="); !ok {
		t.Fatal("valid base64 rejected")
	}
	for _, value := range []string{"aGVs\nbG8=", "aGVs bG8=", "aGVsbG8", "aGVsbG8===", "a=VsbG8=", "aGVsbG8-"} {
		if _, ok := decodeStrictBase64(value); ok {
			t.Fatalf("%q: expected failure", value)
		}
	}
}

func TestSHA256Validation(t *testing.T) {
	valid := strings.Repeat("a", 64)
	if !validSHA256Hex(valid) {
		t.Fatal("valid hash rejected")
	}
	for _, value := range []string{
		"", strings.Repeat("a", 63), strings.Repeat("a", 65),
		strings.ToUpper(valid), strings.Repeat("g", 64), valid + " ",
	} {
		if validSHA256Hex(value) {
			t.Fatalf("%q: expected invalid", value)
		}
	}
	var digest [32]byte
	if !hashMatches(digest, strings.Repeat("0", 64)) {
		t.Fatal("zero digest should match zero hex")
	}
	if hashMatches(digest, strings.Repeat("A", 64)) {
		t.Fatal("uppercase hex must not match")
	}
}

func TestVersionOutputMatches(t *testing.T) {
	cases := []struct {
		output string
		target string
		valid  bool
	}{
		{"2.9.0\n", "2.9.0", true},
		{" 2.9.0 \n", "2.9.0", true},
		{"2.9.0", "2.9.1", false},
		{"2.9.0\n2.9.1\n", "2.9.0", false},
		{"2.9.0extra\n", "2.9.0", false},
		{"", "2.9.0", false},
		{strings.Repeat("a", 65), strings.Repeat("a", 65), false},
	}
	for _, testCase := range cases {
		if got := versionOutputMatches([]byte(testCase.output), testCase.target); got != testCase.valid {
			t.Fatalf("%q vs %q = %v", testCase.output, testCase.target, got)
		}
	}
}
