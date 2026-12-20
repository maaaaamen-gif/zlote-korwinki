import test from "node:test";
import assert from "node:assert/strict";
import { parseByteRange } from "../src/http-range.js";

test("parses regular and suffix byte ranges and rejects invalid ranges", () => {
  assert.deepEqual(parseByteRange("bytes=10-19", 100), { start: 10, end: 19 });
  assert.deepEqual(parseByteRange("bytes=90-", 100), { start: 90, end: 99 });
  assert.deepEqual(parseByteRange("bytes=-12", 100), { start: 88, end: 99 });
  assert.equal(parseByteRange("bytes=100-110", 100), null);
  assert.equal(parseByteRange("bytes=10-9", 100), null);
  assert.equal(parseByteRange("bytes=0-1,3-4", 100), null);
});
