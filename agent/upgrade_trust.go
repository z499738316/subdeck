package main

// 生产公钥（base64 32 字节）。2.9.0 生产签名 key 的 Ed25519 公钥；私钥不入仓库。
// 测试构建用 -ldflags -X main.embeddedPublicKeyB64=<测试公钥> 覆盖。
// 公钥 SHA-256 指纹：930967f3c9781ea3c3cb0f3b2249589b72433082060e22a19a43eedd637a5d30。
var embeddedPublicKeyB64 = "pX1jT1QWw+r3O6vXfYJFD+VlmWU+JWzwhUFC+9V8GCw="
