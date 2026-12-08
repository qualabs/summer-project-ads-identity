// trustanchors.js — the certificates the player trusts as C2PA signers (#111).
//
// Only the Qualabs demo root CA: a CA we made for the PoC, not on the C2PA
// trust list. A manifest signed with a certificate it issued reads as
// signingCredential.trusted; any other (the c2patool test certificate too)
// as signingCredential.untrusted, and its signature check fails.
//
//   Subject      C=UY, L=Montevideo, O=Qualabs, OU=Ads-Identity PoC - demo only,
//                CN=Qualabs Demo Root CA
//   Valid until  2036-12-04
//   SHA-256      51:23:27:BC:53:8F:C3:BA:F2:73:B0:D5:16:27:DA:96:81:B7:DC:F6:06:55:2F:F0:88:22:51:4A:81:FA:AD:EA
//
// A public certificate: its private key is not in the repository.

export const TRUST_ANCHORS = `
-----BEGIN CERTIFICATE-----
MIICNzCCAd6gAwIBAgIUHTWr69IcRvdg3JqaD5lVs71l+bUwCgYIKoZIzj0EAwIw
ejELMAkGA1UEBhMCVVkxEzARBgNVBAcMCk1vbnRldmlkZW8xEDAOBgNVBAoMB1F1
YWxhYnMxJTAjBgNVBAsMHEFkcy1JZGVudGl0eSBQb0MgLSBkZW1vIG9ubHkxHTAb
BgNVBAMMFFF1YWxhYnMgRGVtbyBSb290IENBMB4XDTI2MTIwNzE5MzU1MloXDTM2
MTIwNDE5MzU1MlowejELMAkGA1UEBhMCVVkxEzARBgNVBAcMCk1vbnRldmlkZW8x
EDAOBgNVBAoMB1F1YWxhYnMxJTAjBgNVBAsMHEFkcy1JZGVudGl0eSBQb0MgLSBk
ZW1vIG9ubHkxHTAbBgNVBAMMFFF1YWxhYnMgRGVtbyBSb290IENBMFkwEwYHKoZI
zj0CAQYIKoZIzj0DAQcDQgAELgCV4oNn8ZSB2vABviLt11i/wblpgEnkWzjm6oe8
GGTcJSxuJ+SAPBbCdjOZ28HpYuCiCtqgTFnBj60g3xV7d6NCMEAwDwYDVR0TAQH/
BAUwAwEB/zAOBgNVHQ8BAf8EBAMCAYYwHQYDVR0OBBYEFJlxvK4keVPMqXKbKcfY
czevGvoHMAoGCCqGSM49BAMCA0cAMEQCIGMi4jbD/+n8ghIdL00hpFD9U0rhbTD/
YkI4JED0d01IAiAidlFrnnfIm6ofhzaPU4mIOIrCwvvHbLywnqwR8WYCQw==
-----END CERTIFICATE-----
`;
