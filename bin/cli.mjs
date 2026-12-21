#!/usr/bin/env node
import { run, workspace, explain } from "../lib/run.mjs";
import { tools } from "../lib/tools.mjs";
const [name, flag, dir, ...more] = process.argv.slice(2);
if (name === "--help") {
  console.log(
    "xlabels-cli TOOL --dir JOB_FOLDER < input.json\n" +
      Object.keys(tools).join("\n"),
  );
} else {
  try {
    if (flag !== "--dir" || !dir || more.length) throw Error("input");
    let text = "";
    process.stdin.setEncoding("utf8");
    for await (const str of process.stdin) {
      text += str;
      if (text.length > 262144) throw Error("limit");
    }
    const result = await run(
      workspace(dir),
      name,
      JSON.parse(text.replace(/^\uFEFF/, "")),
    );
    console.log(JSON.stringify(result));
    if (result.ok === false) process.exitCode = 2;
  } catch (e) {
    console.error(explain(e));
    process.exitCode = 1;
  }
}
