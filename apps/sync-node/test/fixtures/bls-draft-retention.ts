import { randomBytes } from "node:crypto";
import { getHeapSnapshot } from "node:v8";
import { resolveBlsMealDraft } from "../../src/bls-meal-draft.ts";

const marker = randomBytes(32).toString("hex");
const name = "Cre\u0300me d’avoine 🥣";
const start = 640_000;
let announceRead = () => {};
const catalogStarted = new Promise<void>((resolve) => {
  announceRead = resolve;
});
let finishRead = () => {};
const catalogReply = new Promise<never[]>((resolve) => {
  finishRead = () => resolve([]);
});

function startDraft() {
  const inputName = `  ${name}  `;
  const transcript = JSON.parse(
    JSON.stringify(marker + "x".repeat(start - marker.length) + inputName + "y".repeat(65_536)),
  ) as string;
  return resolveBlsMealDraft(
    {
      async getAllAsync() {
        announceRead();
        return catalogReply;
      },
    },
    [{ name: transcript.slice(start, start + inputName.length), portion: null, confidence: 0.5 }],
    "de",
  );
}

async function retainsTranscript(): Promise<boolean> {
  await new Promise(setImmediate);
  if (!global.gc) throw new Error("This fixture requires an exposed garbage collector");
  global.gc();
  const chunks: Buffer[] = [];
  for await (const chunk of getHeapSnapshot()) chunks.push(chunk);
  const snapshot: { strings: string[] } = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  return snapshot.strings.some(
    (text) => text.startsWith(marker) && text.length > marker.length + 100,
  );
}

const pending = startDraft();
await catalogStarted;
const pendingTranscriptRetained = await retainsTranscript();
finishRead();
const draft = await pending;
const completedTranscriptRetained = await retainsTranscript();
console.log(
  JSON.stringify({
    pendingTranscriptRetained,
    completedTranscriptRetained,
    exactName: draft[0]?.name === name,
  }),
);
