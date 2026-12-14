package main

import (
	"crypto/ed25519"
	"encoding/base64"
	"encoding/hex"
	"strings"
)

func validSHA256Hex(value string) bool {
	if len(value) != 64 {
		return false
	}
	for _, r := range value {
		if (r < '0' || r > '9') && (r < 'a' || r > 'f') {
			return false
		}
	}
	return true
}

func hashMatches(digest [32]byte, expected string) bool {
	if !validSHA256Hex(expected) {
		return false
	}
	return hex.EncodeToString(digest[:]) == expected
}

// verifyUpgradeSignature 严格校验 Ed25519：公钥必须 32 字节、签名 base64 严格解码后恰好 64 字节、
// 签名覆盖下载到的精确字节；任何缺失/非法/不匹配都 fail closed。
func verifyUpgradeSignature(data []byte, signatureB64 string) *upgradeError {
	invalid := newUpgradeError(upgradeErrorSignatureInvalid)
	publicKey, ok := decodeStrictBase64(embeddedPublicKeyB64)
	if !ok || len(publicKey) != ed25519.PublicKeySize {
		return invalid
	}
	signature, ok := decodeStrictBase64(signatureB64)
	if !ok || len(signature) != ed25519.SignatureSize {
		return invalid
	}
	if !ed25519.Verify(ed25519.PublicKey(publicKey), data, signature) {
		return invalid
	}
	return nil
}

// decodeStrictBase64 拒绝空白/多行/非法字符/错误填充，并拒绝非零填充位。
func decodeStrictBase64(value string) ([]byte, bool) {
	if value == "" || len(value) > 512 || len(value)%4 != 0 {
		return nil, false
	}
	for _, r := range value {
		valid := (r >= 'A' && r <= 'Z') || (r >= 'a' && r <= 'z') ||
			(r >= '0' && r <= '9') || r == '+' || r == '/' || r == '='
		if !valid {
			return nil, false
		}
	}
	if padding := strings.IndexByte(value, '='); padding >= 0 {
		if len(value)-padding > 2 || strings.Trim(value[padding:], "=") != "" {
			return nil, false
		}
	}
	decoded, err := base64.StdEncoding.Strict().DecodeString(value)
	if err != nil {
		return nil, false
	}
	return decoded, true
}
