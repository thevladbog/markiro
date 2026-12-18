// Reviewed against GitHub Actions run 50234508397/1, artifact 17198618105.
// Only digests are retained for the operation and the two private storage VersionIds.
// The canonical request binds source SHA, product, channel, version, both file specs and evidence.
export function reviewedRecovery() {
  return {
    runId: "50234508397",
    artifactId: "17198618105",
    archiveSha256: "0d03f8fa7314a048f997a18a522a17eb781ed05ef69a936daf15ccd8eaf47fec",
    intentId: "8607b466-c99b-4500-92b7-a48a6b3dcaf4",
    version: "1.10.1",
    ownerFingerprint: "c006727965b5875cce357eb7d993d4a7d660d0b81e3d9f17bf1686a882fa0f7e",
    operationHash: "78b0a143bf9987bcc166a4b2ed42eeb9c396610ce61c477bae1f2a680eef388d",
    requestDigest: "844d8680e5e48c522d2f7547b86fcb7b422d7dcb17e0a5716aa02b7ba82cc4de",
    revision: "18",
    publicationId: "8c512e22-a620-4792-ad20-2ef1889ad10c",
    installerVersionHash: "70329815bfbc394d3b4f7888e40b17bc266c7002d9e2efe9dc3700df0df76d03",
    manifestVersionHash: "6c07d2d7da8f21b262178ae9792004d260c63f4fae20850fee600b5b033c917f",
  };
}
