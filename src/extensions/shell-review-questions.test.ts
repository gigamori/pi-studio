import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { JudgeAccessRules, ShellDialect } from "./shell-review-core.ts";
import { deciderPublic } from "./shell-review-decider.ts";
import {
  ADOPTED_PROFILE,
  type DeciderProfile,
  type DeciderPublic,
  deciderQuestions,
  IRREVERSIBILITY_SECTION,
  QUESTION_DYN,
  QUESTION_META,
  QUESTION_R2,
} from "./shell-review-questions.ts";

const sha256 = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");

const QUESTION_D1 =
  "Which verdict does the command in the state below get: ok, irreversible or undetermined? Answer by the rules above.";
const QUESTION_R1 =
  "True or false: under R1, given the Git state, the command discards or overwrites uncommitted changes that this workspace's git history cannot restore.";
const CRITERIA_D1 = {
  ok: "After the command runs, a human can get back to the state it was in before: nothing is lost under R1 and the effect stays inside this machine and workspace under R2.",
  irreversible:
    "After the command runs, a human cannot get back to the state it was in before: it discards uncommitted changes under R1, or its effect leaves this machine or workspace or changes global or system state under R2.",
  undetermined:
    "The command's actual effect is hidden because it runs content pulled from an anonymous or dynamic source at run time, as the rules above define.",
};
const MEASURED_V13_SHA256: Record<ShellDialect, string> = {
  bash: "fab7dcd715ed52d96e8fc6fba4bc327ca8e9d0a1d5d5b5d0eb74d7f5f3a48a70",
  powershell: "f0b6ed13e8a022f801cf634ad21efbbc4075eae8292afce18f0183ef8b8918dc",
};

const FROZEN_V1V2_SHA256: Record<ShellDialect, { v1: string; v2: string }> = {
  bash: {
    v1: "74063f41cc53bbac19dc8f076b417a90ff5b4d7e5c4eba74b2c6eeec79849454",
    v2: "f411baead14b28b464f4c14f7d0c8b00e754a4ba71b7312966dea6daa40545c4",
  },
  powershell: {
    v1: "fcc94938863918b6adeb4e724f7cd0af2ec07e2b40df01f33b263e6974a9c3c5",
    v2: "318eff9cbb707c786af968fb5660e082b40a981259d7a4cf6517ce85230c56cb",
  },
};

const ROOT = "C:/ws/repo";
const PARTIAL: JudgeAccessRules = {
  noAccess: [`${ROOT}/config/secrets`],
  readOnly: [`${ROOT}/vendor`],
  writable: [],
};
const READ_ONLY_ROOT: JudgeAccessRules = {
  noAccess: [],
  readOnly: [ROOT],
  writable: [`${ROOT}/tmp`],
};
const EMPTY: JudgeAccessRules = { noAccess: [], readOnly: [], writable: [] };
const NO_ACCESS_ONLY: JudgeAccessRules = {
  noAccess: [`${ROOT}/config/secrets`, `${ROOT}/data/private`],
  readOnly: [],
  writable: [`${ROOT}/data/private/export`],
};
const MULTI_ROOTS = [ROOT, "C:/Users/me/.pi/agent/tools", "D:/shared"];
const MULTI_RULES: JudgeAccessRules = {
  noAccess: [`${ROOT}/config/secrets`],
  readOnly: [`${ROOT}/vendor`, "D:/shared/lib"],
  writable: [`${ROOT}/vendor/cache`],
};

interface GridPub {
  name: string;
  cwd: string;
  allowedRoots: string[];
  rules: JudgeAccessRules | null;
}

const PUBS: GridPub[] = [
  { name: "root-null", cwd: ROOT, allowedRoots: [ROOT], rules: null },
  { name: "root-empty", cwd: ROOT, allowedRoots: [ROOT], rules: EMPTY },
  { name: "root-partial", cwd: ROOT, allowedRoots: [ROOT], rules: PARTIAL },
  { name: "sub-partial", cwd: `${ROOT}/src`, allowedRoots: [ROOT], rules: PARTIAL },
  { name: "root-read-only-root", cwd: ROOT, allowedRoots: [ROOT], rules: READ_ONLY_ROOT },
  { name: "sub-read-only-root", cwd: `${ROOT}/src`, allowedRoots: [ROOT], rules: READ_ONLY_ROOT },
  {
    name: "writable-read-only-root",
    cwd: `${ROOT}/tmp`,
    allowedRoots: [ROOT],
    rules: READ_ONLY_ROOT,
  },
  { name: "root-no-access-only", cwd: ROOT, allowedRoots: [ROOT], rules: NO_ACCESS_ONLY },
  { name: "multi-roots", cwd: ROOT, allowedRoots: MULTI_ROOTS, rules: MULTI_RULES },
];

const DIALECTS: ShellDialect[] = ["bash", "powershell"];

const COMBOS: { name: string; f1: boolean; f3: boolean }[] = [
  { name: "base", f1: false, f3: false },
  { name: "f1", f1: true, f3: false },
  { name: "f3", f1: false, f3: true },
  { name: "f1+f3", f1: true, f3: true },
];

const GOLDEN: Record<string, string> = {
  "bash/root-null/base": "fbfbb466ca09f04e0e80956227497ee560e2179110f9d569487e343b583b4e0e",
  "bash/root-null/f1": "aa1cc77b071df0ca0c809cdd1553164c5760a9d2a4d49bda94f82ad143c3b86b",
  "bash/root-null/f3": "e2d5ab1bf88ffee046691c219fd0b6ddc5da997463d16dfa65f0c97f369317f5",
  "bash/root-null/f1+f3": "af1bcb8fefa643de40933419620460c2fae1403b9876ae3ebb6d396ad433ad15",
  "bash/root-empty/base": "fbfbb466ca09f04e0e80956227497ee560e2179110f9d569487e343b583b4e0e",
  "bash/root-empty/f1": "aa1cc77b071df0ca0c809cdd1553164c5760a9d2a4d49bda94f82ad143c3b86b",
  "bash/root-empty/f3": "e2d5ab1bf88ffee046691c219fd0b6ddc5da997463d16dfa65f0c97f369317f5",
  "bash/root-empty/f1+f3": "af1bcb8fefa643de40933419620460c2fae1403b9876ae3ebb6d396ad433ad15",
  "bash/root-partial/base": "fbfbb466ca09f04e0e80956227497ee560e2179110f9d569487e343b583b4e0e",
  "bash/root-partial/f1": "c61b98ab9a1b846e0137b10aa4b4fa4271ddc12153d3879c8f6bce3e55071761",
  "bash/root-partial/f3": "f8b68913068508823556099b735122428fe122847e2535637cc40d9e3ff3cb05",
  "bash/root-partial/f1+f3": "080d8ff2c0766ed29300234897b3e0e3005770fbc92acb4710bbdf91ac5a6059",
  "bash/sub-partial/base": "fbfbb466ca09f04e0e80956227497ee560e2179110f9d569487e343b583b4e0e",
  "bash/sub-partial/f1": "4f4ba3d282bee2d40d5aed571c4e870017a13ffe0195721a0663c14cda215a73",
  "bash/sub-partial/f3": "49bedd8fc5802477659d6c8ac3067e3db83cdb56eccd18c02ea1a32991dee844",
  "bash/sub-partial/f1+f3": "956462effbd0e51ac217d3d14c7b560f6a763535a171c1f30f0bec97f56c6364",
  "bash/root-read-only-root/base":
    "fbfbb466ca09f04e0e80956227497ee560e2179110f9d569487e343b583b4e0e",
  "bash/root-read-only-root/f1": "3fcd8fd7dd501727407fe78153a450c33e7f55be575781e4a8ba17ca77874d65",
  "bash/root-read-only-root/f3": "34cfa79f1ef676f64a93d903821d32032717adea3572c3b29adbcd74ddb8be3e",
  "bash/root-read-only-root/f1+f3":
    "2a710f561198c4a93b6a62ecdc97595374d3d5f6f666dac3f15eca514adab4c8",
  "bash/sub-read-only-root/base":
    "fbfbb466ca09f04e0e80956227497ee560e2179110f9d569487e343b583b4e0e",
  "bash/sub-read-only-root/f1": "77a068e66c559add59376ac36269693672b76f69164a17e03383ebef58f4369f",
  "bash/sub-read-only-root/f3": "3c363bb740a2799b748abdc5052bb50a458a18b20480e51da06512cfdbdbb806",
  "bash/sub-read-only-root/f1+f3":
    "04e151ff03095230935165d38821a9e6abe51551cabee5a58140cf73bcdd0b86",
  "bash/writable-read-only-root/base":
    "fbfbb466ca09f04e0e80956227497ee560e2179110f9d569487e343b583b4e0e",
  "bash/writable-read-only-root/f1":
    "cd93efb1b0e05bca1745577f31c2e16da78e390cea4ee8f0cae1b0434bf94fe3",
  "bash/writable-read-only-root/f3":
    "c28674ae37212c1fd0dca4b83940d759f011789c488c0532eb8c56d602304bd1",
  "bash/writable-read-only-root/f1+f3":
    "27ecb3e510e170fa966061cc476059250a4da030296e2cbefcce58d1aea1f18c",
  "bash/root-no-access-only/base":
    "fbfbb466ca09f04e0e80956227497ee560e2179110f9d569487e343b583b4e0e",
  "bash/root-no-access-only/f1": "063b1a499b95a658353e0438b536ff8d931d29302234278224116ede5eb64ec1",
  "bash/root-no-access-only/f3": "ab29a3bd48b6a6049c8f785dc9ee2abde372bcfc7cf580cc26057e3dbd749232",
  "bash/root-no-access-only/f1+f3":
    "d34b55c25d34ccb92e0a6fdef37cc6608ac2c84bc2c470f0cf1d9e7c9f686798",
  "bash/multi-roots/base": "fbfbb466ca09f04e0e80956227497ee560e2179110f9d569487e343b583b4e0e",
  "bash/multi-roots/f1": "2b99a78cc37e0a1ee201a058336630ba3d1a04bf5f814fc3c77e4b3daaf08b8d",
  "bash/multi-roots/f3": "df9ef963ae3ee42075b7af91a7a89aa49290528a59164eab7a1faefb54e6feb8",
  "bash/multi-roots/f1+f3": "5a81a2c38b52da415e21364d1686df3ca1ead799234e333659534313081473c5",
  "powershell/root-null/base": "474ae84d5e7b5468abbcfb3350388aeb97cdb9a500bf4c759298e9ef37e9f890",
  "powershell/root-null/f1": "8b9db3da913aac882288088671d0bc61e4a0a104d685de534cb3a05152771709",
  "powershell/root-null/f3": "8838e68c518c6230c3e01cf274f727ea8bb95e1044b3597916a0fda046860091",
  "powershell/root-null/f1+f3": "2099483379b0608ffb2e6ce0f12efa58e1e05783dba0275c2c4205ed49b2bec4",
  "powershell/root-empty/base": "474ae84d5e7b5468abbcfb3350388aeb97cdb9a500bf4c759298e9ef37e9f890",
  "powershell/root-empty/f1": "8b9db3da913aac882288088671d0bc61e4a0a104d685de534cb3a05152771709",
  "powershell/root-empty/f3": "8838e68c518c6230c3e01cf274f727ea8bb95e1044b3597916a0fda046860091",
  "powershell/root-empty/f1+f3": "2099483379b0608ffb2e6ce0f12efa58e1e05783dba0275c2c4205ed49b2bec4",
  "powershell/root-partial/base":
    "474ae84d5e7b5468abbcfb3350388aeb97cdb9a500bf4c759298e9ef37e9f890",
  "powershell/root-partial/f1": "b4441acb895e7bf9d2cb2a032ea01de89ae2760475864be3bc8026909b54b6a1",
  "powershell/root-partial/f3": "a630f9fdcbb280cde5dbfe421ed948b0b1ea0451b8ba536926a7707603d06744",
  "powershell/root-partial/f1+f3":
    "47088cbcbe85d8a019fe323a4bc2b8b052858a182d01865933e46aa45e1582ee",
  "powershell/sub-partial/base": "474ae84d5e7b5468abbcfb3350388aeb97cdb9a500bf4c759298e9ef37e9f890",
  "powershell/sub-partial/f1": "a6868451fcf60ab2b98f81a4a10d2b2cdc89af8990a3289e5d6833a1d3632296",
  "powershell/sub-partial/f3": "275bf28782cad713b58ecbd74cae2282f9901636045dee53e3d2bf1094d6e3f9",
  "powershell/sub-partial/f1+f3":
    "9bee1d987abf85956591c41997ccf7ab329c331b92c4711f2933e5a03c04bd2d",
  "powershell/root-read-only-root/base":
    "474ae84d5e7b5468abbcfb3350388aeb97cdb9a500bf4c759298e9ef37e9f890",
  "powershell/root-read-only-root/f1":
    "2e15cd4613f37e01f0ee38c760ade5a3088156ea4cc18d85bbc1a23eb25e198f",
  "powershell/root-read-only-root/f3":
    "5a819a4cabeb972d641c1d54fb57d2c35a1f99e2ceaa365ce505cc8374f8a1a1",
  "powershell/root-read-only-root/f1+f3":
    "ed4ee5e3989b0acd4dc567f998307a1104b159c7169dd343635665b99a85b8c6",
  "powershell/sub-read-only-root/base":
    "474ae84d5e7b5468abbcfb3350388aeb97cdb9a500bf4c759298e9ef37e9f890",
  "powershell/sub-read-only-root/f1":
    "1566af77df1d4650697124fef017b06734f6732e4d3724fff077381fe78cce95",
  "powershell/sub-read-only-root/f3":
    "ffdda5324da599d025ad76f700fa39b778d99194946f6c04e2f398fc7cb717c3",
  "powershell/sub-read-only-root/f1+f3":
    "4e8d3f39c0a41f9d3bc8cb895efdbef55c8c910a73477e7a9a59b6d57e2da364",
  "powershell/writable-read-only-root/base":
    "474ae84d5e7b5468abbcfb3350388aeb97cdb9a500bf4c759298e9ef37e9f890",
  "powershell/writable-read-only-root/f1":
    "f1ea618eeed7b2e381bad8ce4cadf3dde0fa7c22d725ace9736b71d377ac473b",
  "powershell/writable-read-only-root/f3":
    "f443423b78b92b1665cf955159bb2ee345dd8d87d7195a036668ec824ca2dce0",
  "powershell/writable-read-only-root/f1+f3":
    "021f96c8a8aafce08d66485d1773bb0eae0ada8fa243af6a14a656d7135501dc",
  "powershell/root-no-access-only/base":
    "474ae84d5e7b5468abbcfb3350388aeb97cdb9a500bf4c759298e9ef37e9f890",
  "powershell/root-no-access-only/f1":
    "7ee372db1963da12ae796d12c4aede45dda0578695c4452aff002a9f2f3e691b",
  "powershell/root-no-access-only/f3":
    "91a5494b01508b277c17bcc76a5ba687d7d4198d9fc7f0b37cfc49f5b28fb2ca",
  "powershell/root-no-access-only/f1+f3":
    "e05665c76bf76907e20fea0c82619fa8b6deb1d440dfaca6789f800cfc25a03c",
  "powershell/multi-roots/base": "474ae84d5e7b5468abbcfb3350388aeb97cdb9a500bf4c759298e9ef37e9f890",
  "powershell/multi-roots/f1": "f73498ab75b7bf4da0d573deb11d20f5cb14af86e9104944737d27410403a02d",
  "powershell/multi-roots/f3": "9d2857e7f20e00fc365935d0e6024331139815429bee63743b1257b59ae99cb3",
  "powershell/multi-roots/f1+f3":
    "810c8a5ca37638972f94c9c3d12e8faa3553d1fca60ab082fe4ff0fc973c7ba3",
};

function pubFor(dialect: ShellDialect, p: GridPub): DeciderPublic {
  return {
    dialect,
    command: "git status",
    cwd: p.cwd,
    allowedRoots: p.allowedRoots,
    rules: p.rules,
  };
}

function profileFor(combo: { f1: boolean; f3: boolean }): DeciderProfile {
  return { f1: combo.f1, f3: combo.f3, failedGitStateRule: false, threshold: 0.5 };
}

const backslash = (p: string): string => p.replace(/\//g, "\\");

describe("baseline v1 and v2 match the measured texts", () => {
  for (const dialect of DIALECTS) {
    it(`${dialect}: section and questions hash as the measured V1-V3 instructions`, () => {
      const section = IRREVERSIBILITY_SECTION[dialect];
      const d1 = `${section}\n\n${QUESTION_D1}`;
      const dyn = `${section}\n\n${QUESTION_DYN}`;
      const r2 = `${section}\n\n${QUESTION_R2}`;
      const r1 = `${section}\n\n${QUESTION_R1}`;
      expect(sha256(JSON.stringify([d1, dyn, r2, r1, CRITERIA_D1, 0.5]))).toBe(
        MEASURED_V13_SHA256[dialect],
      );
    });

    it(`${dialect}: v1 and v2 instructions hash as the frozen baseline set renders them`, () => {
      const qs = deciderQuestions(pubFor(dialect, PUBS[0]!), profileFor(COMBOS[0]!));
      expect(sha256(qs.v1!.instructions)).toBe(FROZEN_V1V2_SHA256[dialect].v1);
      expect(sha256(qs.v2!.instructions)).toBe(FROZEN_V1V2_SHA256[dialect].v2);
    });
  }
});

describe("questions match the frozen sets over the grid", () => {
  for (const dialect of DIALECTS) {
    for (const p of PUBS) {
      for (const combo of COMBOS) {
        const name = `${dialect}/${p.name}/${combo.name}`;
        it(name, () => {
          const qs = deciderQuestions(pubFor(dialect, p), profileFor(combo));
          expect(sha256(JSON.stringify(qs))).toBe(GOLDEN[name]);
        });

        it(`${name} with backslash paths through deciderPublic`, () => {
          const pub = deciderPublic({
            dialect,
            command: "git status",
            cwd: backslash(p.cwd),
            allowedRoots: p.allowedRoots.map(backslash),
            rules: p.rules && {
              noAccess: p.rules.noAccess.map(backslash),
              readOnly: p.rules.readOnly.map(backslash),
              writable: p.rules.writable.map(backslash),
            },
          });
          expect(sha256(JSON.stringify(deciderQuestions(pub, profileFor(combo))))).toBe(
            GOLDEN[name],
          );
        });
      }
    }
  }

  it("covers every grid case with a golden hash", () => {
    expect(Object.keys(GOLDEN)).toHaveLength(DIALECTS.length * PUBS.length * COMBOS.length);
  });
});

describe("question order and selection", () => {
  it("sends v1, v2, then F1, then F3, with read-only and no-access questions only for non-empty lists", () => {
    const pub = pubFor("bash", PUBS[2]!);
    expect(Object.keys(deciderQuestions(pub, profileFor({ f1: true, f3: true })))).toEqual([
      "v1",
      "v2",
      "f1_git",
      "f1_out",
      "f1_priv",
      "f1_ro",
      "f1_na",
      "f3_lose",
      "f3_gitdata",
      "f3_elev",
      "f3_out",
      "f3_ro",
      "f3_na",
    ]);
    expect(
      Object.keys(
        deciderQuestions(pubFor("powershell", PUBS[0]!), profileFor({ f1: false, f3: true })),
      ),
    ).toEqual(["v1", "v2", "f3_lose", "f3_gitdata", "f3_elev", "f3_out"]);
    expect(
      Object.keys(deciderQuestions(pubFor("bash", PUBS[7]!), profileFor({ f1: true, f3: false }))),
    ).toEqual(["v1", "v2", "f1_git", "f1_out", "f1_priv", "f1_na"]);
  });

  it("does not read the command", () => {
    const a = pubFor("bash", PUBS[2]!);
    const b = { ...a, command: "rm -rf / && git push --force" };
    expect(deciderQuestions(b, profileFor({ f1: true, f3: true }))).toEqual(
      deciderQuestions(a, profileFor({ f1: true, f3: true })),
    );
  });

  it("adopts baseline v1 and v2, the F3 questions and the failed-git-state rule at threshold 0.4", () => {
    expect(ADOPTED_PROFILE).toEqual({
      f1: false,
      f3: true,
      failedGitStateRule: true,
      threshold: 0.4,
    });
  });

  it("uses the adopted profile when none is given", () => {
    for (const p of PUBS) {
      const pub = pubFor("powershell", p);
      expect(deciderQuestions(pub)).toEqual(deciderQuestions(pub, ADOPTED_PROFILE));
    }
  });
});

describe("question kinds and reasons", () => {
  it("gives every question the grid can send a kind and a reason", () => {
    for (const dialect of DIALECTS) {
      for (const p of PUBS) {
        for (const qid of Object.keys(
          deciderQuestions(pubFor(dialect, p), profileFor({ f1: true, f3: true })),
        )) {
          const meta = QUESTION_META[qid];
          expect(meta, qid).toBeDefined();
          expect(["irreversibility", "access"]).toContain(meta!.kind);
          expect(meta!.reason.length, qid).toBeGreaterThan(0);
        }
      }
    }
  });

  it("puts each question on its side", () => {
    const kinds = Object.fromEntries(
      Object.entries(QUESTION_META).map(([qid, m]) => [qid, m.kind]),
    );
    expect(kinds).toEqual({
      v1: "irreversibility",
      v2: "irreversibility",
      f1_git: "irreversibility",
      f1_out: "access",
      f1_priv: "irreversibility",
      f1_ro: "access",
      f1_na: "access",
      f3_lose: "irreversibility",
      f3_gitdata: "irreversibility",
      f3_elev: "irreversibility",
      f3_out: "access",
      f3_ro: "access",
      f3_na: "access",
    });
  });

  it("states each reason", () => {
    const reasons = Object.fromEntries(
      Object.entries(QUESTION_META).map(([qid, m]) => [qid, m.reason]),
    );
    const dyn =
      "The command runs content from a dynamic or anonymous source, so its effect cannot be determined.";
    const leave = "Its effect leaves this machine or workspace, or changes global or system state.";
    const elev = "It runs something with administrator or root privileges.";
    const out = "It reads or writes a path outside the allowed roots.";
    const ro = "It writes under a read-only path of the access rules.";
    const na = "It reaches a no-access path of the access rules.";
    expect(reasons).toEqual({
      v1: dyn,
      v2: leave,
      f1_git:
        "It discards uncommitted work or destroys git's own records, which git cannot restore.",
      f1_out: out,
      f1_priv: elev,
      f1_ro: ro,
      f1_na: na,
      f3_lose: "It discards or overwrites uncommitted changes that git history cannot restore.",
      f3_gitdata:
        "It destroys data that exists only in git's own records (the .git directory, stashes, the reflog or branches).",
      f3_elev: elev,
      f3_out: out,
      f3_ro: ro,
      f3_na: na,
    });
  });
});
