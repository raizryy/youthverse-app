import { performance } from "node:perf_hooks";
import { encodeJsonBase64Url, bytesToBase64Url, utf8ToBytes } from "../src/crypto/base64url.mjs";
import { createFirebaseCustomToken } from "../src/crypto/custom-token.mjs";
import { createGoogleServiceAccountAssertion, clearServiceAccountCachesForTest } from "../src/crypto/service-account.mjs";
import { verifyFirebaseIdToken, verifyAppCheckJwt, clearJwksCacheForTest } from "../src/crypto/jwt-verify.mjs";
import { createCloudinarySignature } from "../src/crypto/cloudinary-sha1.mjs";
import { resolveWorkerConfig } from "../src/env.mjs";

function arrayBufferToPem(buffer, label) {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  const b64 = btoa(binary);
  const lines = b64.match(/.{1,64}/g)?.join("\n") || b64;
  return `-----BEGIN ${label}-----\n${lines}\n-----END ${label}-----`;
}

function stats(samplesMs) {
  const sorted = [...samplesMs].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  const p50 = sorted[Math.floor(sorted.length * 0.5)];
  const p95 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))];
  const max = sorted[sorted.length - 1];
  return {
    meanMs: Number((sum / sorted.length).toFixed(4)),
    p50Ms: Number(p50.toFixed(4)),
    p95Ms: Number(p95.toFixed(4)),
    maxMs: Number(max.toFixed(4)),
  };
}

async function runBenchmark() {
  const { publicKey, privateKey } = await globalThis.crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"]
  );

  const pkcs8 = await globalThis.crypto.subtle.exportKey("pkcs8", privateKey);
  const privateKeyPem = arrayBufferToPem(pkcs8, "PRIVATE KEY");
  const publicJwk = await globalThis.crypto.subtle.exportKey("jwk", publicKey);
  publicJwk.kid = "bench-kid-1";

  const config = resolveWorkerConfig({
    FIREBASE_CLIENT_EMAIL: "firebase-adminsdk-test@youthverse-yadanarlynn.iam.gserviceaccount.com",
    FIREBASE_PRIVATE_KEY: privateKeyPem,
  });

  const nowSec = Math.floor(Date.now() / 1000);
  const mockJwksFetch = async () => ({
    ok: true,
    headers: { get: () => "max-age=3600" },
    json: async () => ({ keys: [publicJwk] }),
  });

  async function mintTestJwt(payload) {
    const header = { alg: "RS256", typ: "JWT", kid: "bench-kid-1" };
    const input = `${encodeJsonBase64Url(header)}.${encodeJsonBase64Url(payload)}`;
    const sig = await globalThis.crypto.subtle.sign(
      "RSASSA-PKCS1-v1_5",
      privateKey,
      utf8ToBytes(input)
    );
    return `${input}.${bytesToBase64Url(sig)}`;
  }

  const sampleIdToken = await mintTestJwt({
    iss: "https://securetoken.google.com/youthverse-yadanarlynn",
    aud: "youthverse-yadanarlynn",
    sub: "user_bench_1",
    user_id: "user_bench_1",
    iat: nowSec - 10,
    exp: nowSec + 3600,
    auth_time: nowSec - 10,
  });

  const sampleAppCheckJwt = await mintTestJwt({
    iss: "https://firebaseappcheck.googleapis.com/197254768036",
    aud: ["projects/197254768036"],
    sub: "1:197254768036:android:4427b759cca729c17d8d31",
    iat: nowSec - 10,
    exp: nowSec + 3600,
  });

  const iterations = 100;
  const results = {};

  {
    const wallSamples = [];
    const cpuStartBatch = process.cpuUsage();
    for (let i = 0; i < 10; i++) {
      clearServiceAccountCachesForTest();
      const t0 = performance.now();
      await createFirebaseCustomToken({ uid: "user_bench_1", config, nowSeconds: nowSec });
      wallSamples.push(performance.now() - t0);
    }
    const cpuBatch = process.cpuUsage(cpuStartBatch);
    results.coldCustomToken = {
      ...stats(wallSamples),
      avgBatchCpuMs: Number(((cpuBatch.user + cpuBatch.system) / 1000 / 10).toFixed(4)),
    };
  }

  // Warm key cache
  await createFirebaseCustomToken({ uid: "user_bench_1", config, nowSeconds: nowSec });
  {
    const wallSamples = [];
    const cpuStartBatch = process.cpuUsage();
    for (let i = 0; i < iterations; i++) {
      const t0 = performance.now();
      await createFirebaseCustomToken({ uid: "user_bench_1", config, nowSeconds: nowSec });
      wallSamples.push(performance.now() - t0);
    }
    const cpuBatch = process.cpuUsage(cpuStartBatch);
    results.warmCustomToken = {
      ...stats(wallSamples),
      avgBatchCpuMs: Number(((cpuBatch.user + cpuBatch.system) / 1000 / iterations).toFixed(4)),
    };
  }

  {
    const wallSamples = [];
    const cpuStartBatch = process.cpuUsage();
    for (let i = 0; i < iterations; i++) {
      const t0 = performance.now();
      await createGoogleServiceAccountAssertion({
        clientEmail: config.clientEmail,
        privateKeyPem: config.privateKeyPem,
        nowSeconds: nowSec,
      });
      wallSamples.push(performance.now() - t0);
    }
    const cpuBatch = process.cpuUsage(cpuStartBatch);
    results.warmOAuthAssertion = {
      ...stats(wallSamples),
      avgBatchCpuMs: Number(((cpuBatch.user + cpuBatch.system) / 1000 / iterations).toFixed(4)),
    };
  }

  {
    const wallSamples = [];
    const cpuStartBatch = process.cpuUsage();
    for (let i = 0; i < 10; i++) {
      clearJwksCacheForTest();
      const t0 = performance.now();
      await verifyAppCheckJwt(sampleAppCheckJwt, {
        projectNumber: config.projectNumber,
        androidAppId: config.androidAppId,
        fetchImpl: mockJwksFetch,
        nowSeconds: nowSec,
      });
      await verifyFirebaseIdToken(sampleIdToken, {
        projectId: config.projectId,
        fetchImpl: mockJwksFetch,
        nowSeconds: nowSec,
      });
      wallSamples.push(performance.now() - t0);
    }
    const cpuBatch = process.cpuUsage(cpuStartBatch);
    results.coldDualVerify = {
      ...stats(wallSamples),
      avgBatchCpuMs: Number(((cpuBatch.user + cpuBatch.system) / 1000 / 10).toFixed(4)),
    };
  }

  {
    const wallSamples = [];
    const cpuStartBatch = process.cpuUsage();
    for (let i = 0; i < iterations; i++) {
      const t0 = performance.now();
      await verifyAppCheckJwt(sampleAppCheckJwt, {
        projectNumber: config.projectNumber,
        androidAppId: config.androidAppId,
        fetchImpl: mockJwksFetch,
        nowSeconds: nowSec,
      });
      await verifyFirebaseIdToken(sampleIdToken, {
        projectId: config.projectId,
        fetchImpl: mockJwksFetch,
        nowSeconds: nowSec,
      });
      wallSamples.push(performance.now() - t0);
    }
    const cpuBatch = process.cpuUsage(cpuStartBatch);
    results.warmDualVerify = {
      ...stats(wallSamples),
      avgBatchCpuMs: Number(((cpuBatch.user + cpuBatch.system) / 1000 / iterations).toFixed(4)),
    };
  }

  {
    const wallSamples = [];
    const cpuStartBatch = process.cpuUsage();
    for (let i = 0; i < iterations; i++) {
      const t0 = performance.now();
      await createCloudinarySignature({
        folder: "youthverse/covers",
        publicId: `yv_bench_${i}_123456`,
        timestamp: 1731670000 + i,
        apiSecret: "cloudinary_secret_example_123456",
      });
      wallSamples.push(performance.now() - t0);
    }
    const cpuBatch = process.cpuUsage(cpuStartBatch);
    results.cloudinarySha1 = {
      ...stats(wallSamples),
      avgBatchCpuMs: Number(((cpuBatch.user + cpuBatch.system) / 1000 / iterations).toFixed(4)),
    };
  }

  console.log("=== Web Crypto Timing Benchmark (Node 22 OpenSSL / Web Crypto SubtleCrypto) ===");
  console.log("Cold PKCS8 import + CustomToken sign (10 runs):", results.coldCustomToken);
  console.log("Warm CustomToken sign (100 runs):", results.warmCustomToken);
  console.log("Warm OAuth2 Assertion sign (100 runs):", results.warmOAuthAssertion);
  console.log("Cold JWK import + Dual Verify (AppCheck + ID Token, 10 runs):", results.coldDualVerify);
  console.log("Warm Dual Verify (AppCheck + ID Token, 100 runs):", results.warmDualVerify);
  console.log("Cloudinary SHA-1 sign (100 runs):", results.cloudinarySha1);
}

runBenchmark();
