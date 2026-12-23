import type { PrismaClient } from "@weaver/db/client";
import { describe, expect, it, vi } from "vitest";

import {
  correctLogEntry,
  logCorrectionBudget,
  logCorrectionPrompt,
  normalizeLogCorrection,
} from "./projectLogAi";

describe("logCorrectionPrompt", () => {
  it("wraps the entry in data tags", () => {
    const prompt = logCorrectionPrompt("Teh cat sat.");
    expect(prompt).toContain("<entry>\nTeh cat sat.\n</entry>");
    expect(prompt.toLowerCase()).toContain("data");
  });
});

describe("normalizeLogCorrection", () => {
  it.each(["```", "```markdown", "~~~md"])(
    "removes a model-added %s wrapper",
    (open) => {
      const raw = `${open}\r\nFixed text\r\n${open.slice(0, 3)}`;
      expect(normalizeLogCorrection(raw, "Fixd text")).toBe("Fixed text");
    },
  );

  it.each([
    "```sh\n# rollout\n```",
    "```mermaid\ngraph LR\nA-->B\n```",
    "```\n# rollout\n```",
    "```ts\na\n```\n\nDeploy.\n\n```ts\nb\n```",
  ])("preserves the author's fences in an exact echo of %s", (text) => {
    expect(normalizeLogCorrection(text, text)).toBe(text);
  });

  it("preserves both code blocks when the model fixes prose between them", () => {
    const text = "```sh\n# one\n```\n\nFixd.\n\n```sh\n# two\n```";
    const fixed = text.replace("Fixd", "Fixed");
    expect(normalizeLogCorrection(fixed, text)).toBe(fixed);
    expect(normalizeLogCorrection(`~~~~markdown\n${fixed}\n~~~~`, text)).toBe(
      fixed,
    );
  });

  it("rejects a reply that lost or changed the author's fences", () => {
    const text = "```sh\n# rollout\n```";
    expect(normalizeLogCorrection("# rollout", text)).toBeNull();
    expect(normalizeLogCorrection(text.replace("sh", "md"), text)).toBeNull();
  });

  it("trims the output and rejects empty text", () => {
    expect(normalizeLogCorrection("Fixed text\n", "Fixd text")).toBe(
      "Fixed text",
    );
    expect(normalizeLogCorrection("  \n ", "Fixd text")).toBeNull();
    expect(normalizeLogCorrection("```\n\n```", "Fixd text")).toBeNull();
  });
});

describe("normalizeLogCorrection divergence", () => {
  const original = "Restarted the databse";

  it.each([
    "I'm sorry, but I can't help with that request.",
    "Here is the corrected text:\nRestarted the database",
    "Here is the corrected text: Restarted the database",
    "Restarted.",
    "Restarted the database\n\nLet me know if you need anything else.",
  ])("rejects %j", (reply) => {
    expect(normalizeLogCorrection(reply, original)).toBeNull();
  });

  it("removes echoed entry tags unless the author wrote them", () => {
    expect(
      normalizeLogCorrection(
        "<entry>\nRestarted the database\n</entry>",
        original,
      ),
    ).toBe("Restarted the database");
    const tagged = "<entry>\nvalue\n</entry>";
    expect(normalizeLogCorrection(tagged, tagged)).toBe(tagged);
  });

  it.each([
    ["teh server dont start", "The server doesn't start"],
    ["i has restart it alot", "I have restarted it a lot"],
    [
      "[14:30]: restart\n\nTeh server is back.",
      "[14:30]: restart\n\nThe server is back.",
    ],
    ["サーバーを再起動しまた", "サーバーを再起動しました"],
    ["- fixd build\n- deployd", "- Fixed build\n- Deployed"],
  ])("accepts the correction of %j", (text, reply) => {
    expect(normalizeLogCorrection(reply, text)).toBe(reply);
  });

  it("rejects changed numbers and text lost from a long entry", () => {
    expect(
      normalizeLogCorrection("Restart at 15:30", "Restart at 14:30"),
    ).toBeNull();
    const words = Array.from({ length: 100 }, (_, i) =>
      String.fromCharCode(97 + (i % 26)).repeat(5),
    );
    expect(
      normalizeLogCorrection(words.slice(0, 90).join(" "), words.join(" ")),
    ).toBeNull();
    const lines = words.join("\n");
    expect(
      normalizeLogCorrection(words.slice(10).join("\n"), lines),
    ).toBeNull();
  });

  it("compares a maximum-length line quickly", () => {
    const line = (word: string) => `start ${`${word} `.repeat(2_800)}end`;
    const started = performance.now();
    expect(normalizeLogCorrection(line("abcdef"), line("uvwxyz"))).toBeNull();
    expect(performance.now() - started).toBeLessThan(2_000);
  });
});

describe("logCorrectionBudget", () => {
  it("skips an entry whose correction cannot fit the reply or the context", () => {
    const open = { contextWindow: null, maxOutputTokens: null };
    expect(logCorrectionBudget("Short entry", open)).toBe(4_096);
    expect(logCorrectionBudget("x".repeat(20_000), open)).toBeNull();
    const entry = "x".repeat(3_000);
    expect(
      logCorrectionBudget(entry, { ...open, maxOutputTokens: 500 }),
    ).toBeNull();
    expect(
      logCorrectionBudget(entry, { ...open, contextWindow: 2_000 }),
    ).toBeNull();
  });
});

it("keeps the original when the AI route lookup fails", async () => {
  const findUnique = vi.fn().mockRejectedValue(new Error("route unavailable"));
  const db = { llmRoute: { findUnique } } as unknown as PrismaClient;
  await expect(
    correctLogEntry(db, "project", "Original", {
      ring: null,
      fetchImpl: vi.fn(),
    }),
  ).resolves.toEqual({
    text: "Original",
    corrected: false,
  });
  expect(findUnique).toHaveBeenCalledOnce();
});

describe("normalizeLogCorrection meaning", () => {
  const refuses = (original: string, reply: string) =>
    expect(normalizeLogCorrection(reply, original), reply).toBeNull();

  it.each([
    ["an added not", "The backup is complete.", "The backup is not complete."],
    ["a removed not", "Do not restart the server.", "Do restart the server."],
    ["another verdict", "The backup failed.", "The backup succeeded."],
    [
      "another host",
      "See [docs](https://wiki.example.org/run).",
      "See [docs](https://wiki.example.net/run).",
    ],
  ])("rejects %s", (_name, original, reply) => refuses(original, reply));

  it.each([
    ["```sh\nrm -rf /tmp/a\n```", "```sh\nrm -rf /tmp/b\n```"],
    ["Ran `make depoy` today", "Ran `make deploy` today"],
    ["Text\n\n    make depoy", "Text\n\n    make deploy"],
    ["One\nTwo", "One\n\nTwo"],
    ["One\n\nTwo", "One\nTwo"],
    ["- a\n  - nested", "- a\n- nested"],
    ["Done\n---\nNext", "Done\n***\nNext"],
    ["- [ ] deploy the app", "- [x] deploy the app"],
    ["The old plan", "The ~~old~~ plan"],
    ["Load was a < b today", "Load was a > b today"],
  ])("keeps code and structure of %j", refuses);

  it.each([
    ["[a](./one.md) and [b](./two.md)", "[a](./two.md) and [b](./one.md)"],
    ["See [the runbook](notes) today", "See the runbook today"],
    ["Open www.example.org now", "Open www.example.com now"],
    ["Mail ops@example.org today", "Mail opz@example.org today"],
    ["Edited /etc/hosts today", "Edited /etc/host today"],
    ["Edited config.yaml today", "Edited config.yml today"],
    ["The offset is -5 today", "The offset is 5 today"],
    ["Version 1.2 is live", "Version 1,2 is live"],
  ])("keeps addresses, paths and numbers of %j", refuses);

  it.each([
    ["The job is running", "The job isn't running"],
    ["The job can't run", "The job can run"],
    ["Now restart the job", "Not restart the job"],
    ["Der Dienst läuft", "Der Dienst läuft nicht"],
    ["Es gibt einen Fehler", "Es gibt keinen Fehler"],
    ["Le service marche", "Le service ne marche pas"],
    ["Le service n'est prêt", "Le service est prêt"],
    ["El servicio funciona", "El servicio no funciona"],
    ["Il servizio funziona", "Il servizio non funziona"],
    ["The disk is usable", "The disk is unusable"],
    ["The check was complete", "The check was incomplete"],
    ["The change is possible", "The change is impossible"],
    ["The job is disconnected", "The job is connected"],
    ["Das Ergebnis ist klar", "Das Ergebnis ist unklar"],
    ["Er hat es verstanden", "Er hat es missverstanden"],
    ["The replication is synchronous", "The replication is asynchronous"],
    ["The call is sync", "The call is async"],
    ["Die Abfrage ist async", "Die Abfrage ist sync"],
    ["The culture is aerobic", "The culture is anaerobic"],
    ["The project was managed", "The project was mismanaged"],
    ["The rows are duplicated", "The rows are deduplicated"],
    ["We must read the log", "We must reread the log"],
  ])("keeps the negation of %j", refuses);

  it.each([
    ["The list is in complete order", "The list is incomplete order"],
    ["That was a typical error", "That was atypical error"],
    ["The hash is a sync call", "The hash is async call"],
    ["We are now here", "We are nowhere"],
    ["We re-sign the contract", "We resign the contract"],
    ["There is no table today", "There is notable today"],
    ["Moved 10 000 rows today", "Moved 10000 rows today"],
    ["The backup is ok now", "The backupis now"],
  ])("keeps the words of %j apart", refuses);

  it.each([
    ["The host is now up", "The host is not up"],
    ["It is worth noting", "It is worth nothing"],
    ["Mein Dienst lief heute", "Kein Dienst lief heute"],
    ["Es gibt kleine Fehler", "Es gibt keine Fehler"],
    ["La mia macchina funziona", "La mai macchina funziona"],
    ["Das war rein technisch", "Das war rien technisch"],
  ])("takes no word of %j for a misspelt negation", refuses);

  it.each([
    ["Ich habs nich geschaft", "Ich hab's nicht geschafft"],
    ["Das geht nciht", "Das geht nicht"],
    ["Es gibt kien Problem", "Es gibt kein Problem"],
    ["Das läuft garnicht mehr", "Das läuft gar nicht mehr"],
    ["Geht nix mehr", "Geht nichts mehr"],
    ["It does nto work", "It does not work"],
    ["It dosnt work", "It doesn't work"],
    ["We havnt tested it", "We haven't tested it"],
    ["I cna't log in", "I can't log in"],
    ["Nohting changed", "Nothing changed"],
    ["Noone was there", "No one was there"],
  ])("corrects the misspelt negation in %j", (text, reply) => {
    expect(normalizeLogCorrection(reply, text)).toBe(reply);
  });

  it.each([
    ["We turned the alarm on", "We turned the alarm off"],
    ["The light is on today", "The light is in today"],
    ["Restart before the backup", "Restart after the backup"],
    ["The server is down", "The server is up"],
    ["Alice replaced Bob today", "Bob replaced Alice today"],
    ["We added the server", "We ended the server"],
    ["We stopped the old worker", "We stopped the old broker"],
    ["The release is ready", "The release is maybe ready"],
    ["Deploy the release today", "Deploy release"],
    ["ディスクは有効です", "ディスクは無効です"],
    ["サーバーは動きます", "サーバーは動きません"],
  ])("keeps the words of %j", refuses);

  it.each([
    ["we has deploy the new verison", "We have deployed the new version"],
    ["Server are down sinse monday", "The server is down since Monday"],
    ["I recieved a eror mesage", "I received an error message"],
    ["The results is definately wrong.", "The results are definitely wrong."],
    [
      "Its not working, we dont know why",
      "It's not working, we don't know why",
    ],
    ["Need to chek log befor restart", "Need to check the log before restart"],
    ["Der server wurde neugestarted", "Der Server wurde neugestartet"],
    ["Wir haben die Datenbnak gesichert", "Wir haben die Datenbank gesichert"],
    ["Die Fehler ist behoben worden", "Der Fehler ist behoben worden"],
    ["Ubersicht fur das Team", "Übersicht für das Team"],
    ["Er wurde neu gestartet", "Er wurde neugestartet"],
    ["Er wurde nochmal neugestartet", "Er wurde noch mal neu gestartet"],
    ["Alles auf geräumt", "Alles aufgeräumt"],
    ["Er ist an gemeldet", "Er ist angemeldet"],
    ["Der Eintrag ist un gültig", "Der Eintrag ist ungültig"],
    ["Er sagt daß es läuft", "Er sagt, dass es läuft"],
    ["Die Datei ist groesser geworden", "Die Datei ist größer geworden"],
    ["Checked in to the hotel", "Checked into the hotel"],
    ["is running again", "It is running again"],
    ["Läuft, war nur das Netz", "Läuft, es war nur das Netz"],
    ["The host is dis connected", "The host is disconnected"],
    ["The meeting is at 3pm", "The meeting is at 3 pm"],
    ["Die e-mail kam an", "Die Email kam an"],
    ["The log in can not work", "The login cannot work"],
    ["We set up the set up", "We set up the setup"],
    ["Die Dienste ist nicht erreichbar", "Die Dienste sind nicht erreichbar"],
    [
      "see [the dcos](https://example.org/a)",
      "See [the docs](https://example.org/a).",
    ],
    ["ran `npm ci` on teh host", "Ran `npm ci` on the host"],
    [
      "## Relase notes\n\n- [ ] taged v1.2",
      "## Release notes\n\n- [ ] tagged v1.2",
    ],
  ])("accepts the honest correction of %j", (text, reply) => {
    expect(normalizeLogCorrection(reply, text)).toBe(reply);
  });

  it("compares long unbroken runs quickly", () => {
    const text = `${"a".repeat(12_000)} ${"`a ".repeat(1_000)}`.trim();
    const started = performance.now();
    normalizeLogCorrection(`${text}a`, text);
    expect(performance.now() - started).toBeLessThan(2_000);
  });

  it.each([
    ["dots", `a${".,".repeat(9_900)}x`],
    ["brackets", `https://a.b/${")".repeat(19_800)}x`],
  ])("compares long runs of %s quickly", (_name, text) => {
    const started = performance.now();
    normalizeLogCorrection(`${text}y`, text);
    expect(performance.now() - started).toBeLessThan(150);
  });
});
