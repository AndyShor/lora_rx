/*
 * contact-tests.js - the automatic tests of step 4: token rules, own token and
 * contact list. No page elements in this file.
 *
 * The own token and the existing contacts are not changed. The tests add two
 * contacts of their own and delete them again.
 */
import { generateToken, groupToken, nameProblem, normalizeToken, tokenProblem } from "./token-format.js";
import { hideTokens, splitLine } from "./protocol.js";

function expect(actual, expected, what) {
  if (actual !== expected) {
    throw new Error(what + ": expected " + JSON.stringify(expected) + ", got " + JSON.stringify(actual));
  }
}

/** Sends ADD, RETOKEN or NAME and returns the number of the contact. */
async function contactCommand(board, line, name) {
  const answer = await board.request(line);
  const [kind, number, answeredName] = splitLine(answer, 3);
  if (kind !== "CONTACT") throw new Error(hideTokens(line) + ": board reports " + answer);
  expect(answeredName, name, "name in the answer");
  return number;
}

async function refused(board, line, expected) {
  expect(await board.request(line), expected, hideTokens(line));
}

export const CONTACT_TESTS = [
  ["Token rules in the page", async () => {
    expect(normalizeToken(" 7kq2-m9xd 4tra–w8hf "), "7KQ2M9XD4TRAW8HF", "typed token");
    expect(groupToken("7KQ2M9XD4TRAW8HF"), "7KQ2-M9XD-4TRA-W8HF", "groups");
    for (const good of ["ABCDEFGH1234", "A".repeat(32)]) expect(tokenProblem(good), "", good);
    for (const bad of ["", "ABCDEFGH123", "A".repeat(33), "ABCDEFGH123!", "АВСЕНКМОРТХ12", "ÄBCDEFGH1234"]) {
      if (tokenProblem(bad) === "") throw new Error("accepted: " + bad);
    }
    expect(nameProblem("Ж".repeat(20)), "", "40 bytes");
    if (nameProblem("Ж".repeat(21)) === "") throw new Error("accepted: name with 42 bytes");

    const generated = new Set(Array.from({ length: 1000 }, generateToken));
    expect(generated.size, 1000, "different tokens");
    for (const token of generated) {
      if (!/^[0-9A-HJKMNP-TV-Z]{16}$/.test(token)) throw new Error("generated: " + token);
    }
    return "OK, 1000 tokens generated";
  }],

  ["Own token", async (board) => {
    const answer = await board.request("OWN?");
    if (!answer.startsWith("OWN,")) throw new Error("board reports: " + answer);
    const token = answer.slice("OWN,".length);
    await refused(board, "OWN,TOOSHORT", "ERR,OWN,bad token");
    await refused(board, "OWN,", "ERR,OWN,bad token");
    if (token === "") return "not set yet; wrong tokens are refused";

    expect(await board.request("OWN," + token), "OK,OWN", "saving the same token");
    await refused(board, "ADD," + token + ",Test", "ERR,ADD,own token");
    expect(await board.request("OWN?"), answer, "own token afterwards");
    return "set, unchanged, refused as a contact";
  }],

  ["Add, rename, new token, delete", async (board) => {
    const [first, second, third] = [generateToken(), generateToken(), generateToken()];
    const added = [];
    try {
      const anna = await contactCommand(board, "ADD," + first + ",Test, Anna", "Test, Anna");
      added.push(anna);
      const boris = await contactCommand(board, "ADD," + second + ",Борис 你好 👍", "Борис 你好 👍");
      added.push(boris);
      if (anna === boris) throw new Error("both contacts have the number " + anna);

      await refused(board, "ADD," + first + ",Test", "ERR,ADD,duplicate");
      await refused(board, "OWN," + first, "ERR,OWN,duplicate");
      await refused(board, "RETOKEN," + anna + "," + second, "ERR,RETOKEN,duplicate");
      await contactCommand(board, "RETOKEN," + anna + "," + third, "Test, Anna");
      const longest = "Ж".repeat(20);
      expect(await contactCommand(board, "NAME," + anna + "," + longest, longest), anna, "number after renaming");
      await refused(board, "NAME," + anna + "," + longest + "x", "ERR,NAME,bad name");
      await refused(board, "NAME," + anna + ",", "ERR,NAME,bad name");
    } finally {
      for (const number of added) await board.request("FORGET," + number);
    }
    for (const number of added) await refused(board, "FORGET," + number, "ERR,FORGET,unknown contact");
    return "two contacts added, changed and deleted";
  }],

  ["Wrong commands are refused", async (board) => {
    const token = generateToken();
    await refused(board, "ADD," + token, "ERR,ADD,bad token");
    await refused(board, "ADD," + token + ",", "ERR,ADD,bad name");
    await refused(board, "ADD," + "A".repeat(33) + ",Test", "ERR,ADD,bad token");
    await refused(board, "ADD,abcdefgh1234,Test", "ERR,ADD,bad token");
    await refused(board, "NAME,0,Test", "ERR,NAME,unknown contact");
    await refused(board, "NAME,-1,Test", "ERR,NAME,unknown contact");
    await refused(board, "NAME,99999999999999999999,Test", "ERR,NAME,unknown contact");
    await refused(board, "RETOKEN,abc," + token, "ERR,RETOKEN,unknown contact");
    await refused(board, "FORGET,", "ERR,FORGET,unknown contact");
    await refused(board, "HELLO,1,", "ERR,HELLO,time missing");
    return "10 commands";
  }],
];
