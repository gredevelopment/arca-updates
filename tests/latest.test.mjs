import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const latestPath = path.join(root, "latest.json");
const requiredPlatforms = ["darwin-aarch64", "darwin-x86_64", "windows-x86_64"];
const semverPattern =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const base64Pattern = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

function loadLatest() {
  let parsed;
  assert.doesNotThrow(() => {
    parsed = JSON.parse(fs.readFileSync(latestPath, "utf8"));
  }, "latest.json must be valid JSON");
  assert.ok(parsed && typeof parsed === "object" && !Array.isArray(parsed));
  return parsed;
}

function isIsoUtcTimestamp(value) {
  if (typeof value !== "string") return false;
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?Z$/.exec(value);
  if (!match) return false;
  const [, year, month, day, hour, minute, second] = match.map(Number);
  if (month < 1 || month > 12 || hour > 23 || minute > 59 || second > 59) return false;
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (day < 1 || day > daysInMonth) return false;
  return Number.isFinite(Date.parse(value));
}

function assertBase64Text(value, label) {
  assert.equal(typeof value, "string", `${label} must be a string`);
  assert.ok(value.length > 0, `${label} must not be empty`);
  assert.match(value, base64Pattern, `${label} must be valid base64`);
  const decoded = Buffer.from(value, "base64");
  assert.ok(decoded.length > 0, `${label} must decode to non-empty data`);
  assert.equal(decoded.toString("base64"), value, `${label} must be canonical base64`);
  return decoded;
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

test("latest.json has a semver version, ISO UTC publication date, and release notes", () => {
  const latest = loadLatest();

  assert.equal(typeof latest.version, "string");
  assert.match(latest.version, semverPattern, "version must be valid semver");
  assert.ok(isIsoUtcTimestamp(latest.pub_date), "pub_date must be an ISO 8601 UTC timestamp");
  assert.equal(typeof latest.notes, "string", "notes must be present");
  assert.ok(latest.notes.trim().length > 0, "notes must not be empty");
});

test("latest.json includes every required platform with a URL and signature", () => {
  const latest = loadLatest();
  assert.ok(latest.platforms && typeof latest.platforms === "object", "platforms must be an object");

  for (const platform of requiredPlatforms) {
    assert.ok(
      Object.hasOwn(latest.platforms, platform),
      `platforms must include required platform ${platform}`,
    );
  }

  for (const [platform, entry] of Object.entries(latest.platforms)) {
    assert.ok(entry && typeof entry === "object" && !Array.isArray(entry), `${platform} must be an object`);
    assert.equal(typeof entry.url, "string", `${platform}.url must be a string`);
    assert.ok(entry.url.trim().length > 0, `${platform}.url must not be empty`);
    assert.equal(typeof entry.signature, "string", `${platform}.signature must be a string`);
    assert.ok(entry.signature.trim().length > 0, `${platform}.signature must not be empty`);
  }
});

test("each platform URL points to the same release version as the manifest", () => {
  const latest = loadLatest();
  assert.equal(typeof latest.version, "string");
  const version = latest.version;

  assert.ok(latest.platforms && typeof latest.platforms === "object");
  const platforms = Object.entries(latest.platforms);
  assert.ok(platforms.length >= requiredPlatforms.length);

  for (const [platform, entry] of platforms) {
    const url = new URL(entry.url);
    assert.equal(url.protocol, "https:", `${platform}.url must use HTTPS`);
    const segments = url.pathname.split("/").filter(Boolean);
    assert.ok(
      segments.includes(`v${version}`),
      `${platform}.url must reference release tag v${version}: ${url.href}`,
    );
    assert.equal(
      segments.filter((segment) => /^v\d/.test(segment)).length,
      1,
      `${platform}.url must contain exactly one release tag`,
    );
    assert.ok(segments.at(-1), `${platform}.url must include a release asset filename`);
  }
});

test("each platform signature is valid base64 Tauri signature text for the release version", () => {
  const latest = loadLatest();
  assert.equal(typeof latest.version, "string");
  const versionPattern = new RegExp(`^version:${escapeRegExp(latest.version)}$`);

  assert.ok(latest.platforms && typeof latest.platforms === "object");
  for (const [platform, entry] of Object.entries(latest.platforms)) {
    const decoded = assertBase64Text(entry.signature, `${platform}.signature`);
    const text = decoded.toString("utf8");
    assert.ok(text.endsWith("\n"), `${platform}.signature text must end with a newline`);

    const lines = text.trimEnd().split(/\r?\n/);
    assert.equal(lines.length, 4, `${platform}.signature must contain four Tauri signature lines`);
    assert.match(
      lines[0],
      /^untrusted comment: signature from tauri secret key$/,
      `${platform}.signature must start with a Tauri untrusted comment`,
    );
    assertBase64Text(lines[1], `${platform}.signature embedded signature`);
    assert.match(lines[2], /^trusted comment: /, `${platform}.signature must include a trusted comment`);
    assertBase64Text(lines[3], `${platform}.signature embedded global signature`);

    const fields = lines[2].slice("trusted comment: ".length).split("\t");
    assert.ok(
      fields.some((field) => versionPattern.test(field)),
      `${platform}.signature trusted comment must contain ${versionPattern.source}`,
    );
  }
});
