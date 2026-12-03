package main

// 生产公钥（base64 32 字节）。占位值，发布前由部署角色生成生产 key 并只替换本常量；
// 私钥不入仓库。测试构建用 -ldflags -X main.embeddedPublicKeyB64=<测试公钥> 覆盖。
// 公钥 SHA-256 指纹：debd7a55ae85ce1a3a9a7a4bc36138021c81ada83115ecca4a9ba1c66b2616b5。
var embeddedPublicKeyB64 = "aFY+nlblh7zxQLntmrZccnfoEUFZyguOnSElQ64IOH8="
