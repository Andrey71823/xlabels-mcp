# XLabels MCP and CLI

A local way to go from a list of SKUs to printable Code 128 labels, then check the finished PDF against the order. One Node.js package provides both a JSON command line and an MCP server over stdio.

## Would you catch two labels in the wrong order?

I made a 500-page test PDF and swapped pages 18 and 204. Every barcode scanned. All 500 were accounted for. If a packer takes one label per box in sequence, two boxes get the wrong sticker.

![The two pages from the test PDF. Page 18 has WH-0204 and page 204 has WH-0018.](order-check.png)

Set `ordered` to `true` when the PDF must follow a packing list. Run `npm run test:500` in a Git checkout after installing dependencies to reproduce the swap locally with synthetic labels.

```json
{
  "file": "labels.pdf",
  "expected": { "first": "WH-0001", "count": 500 },
  "ordered": true
}
```

The `verify_label_pdf` report lists `wrongOrderPages: [18, 204]` and returns `ok: false`. Page numbers start at 1. The report omits the scanned values. Open the flagged pages and check the boxes before printing. A missing page can shift many subsequent labels.

[Try the browser example](https://xlabels.app/amazon-fnsku-pdf-to-thermal/#sample-sparse) with a 30-up sheet containing labels in slots 1, 4 and 9. It works without installing this package.

## Run a job

Use Node.js 22.18 or newer and a dedicated local folder. Install from the tagged source.

```sh
git clone --branch v0.2.2 --depth 1 https://github.com/Andrey71823/xlabels-mcp.git
cd xlabels-mcp
npm ci --ignore-scripts
mkdir jobs
node bin/cli.mjs generate_labels_pdf --dir jobs < example.json
```

In PowerShell replace the last line with `Get-Content -Raw example.json | node bin/cli.mjs generate_labels_pdf --dir jobs`. The command prints a JSON object containing the generated file name. Open it in jobs. You should see five pages from SN-0098 through SN-0102. Use its name as the file field in the next command.

```sh
echo '{"file":"YOUR-FILE.pdf","expected":{"first":"SN-0098","count":5}}' | node bin/cli.mjs verify_label_pdf --dir jobs
```

CLI exit status is 0 for success, 2 when the report needs review, and 1 for an error.

## Choose the right command

The [tagged source](https://github.com/Andrey71823/xlabels-mcp/tree/v0.2.2) works independently of registry listings. To try both commands from a separate project, start in the checkout after `npm ci`. The local link uses the dependencies already installed there.

```sh
mkdir ../xlabels-client
cd ../xlabels-client
npm init -y
npm install --offline --ignore-scripts --install-links=false ../xlabels-mcp
mkdir "Label jobs"
npx --offline xlabels-cli --help
npx --offline xlabels-mcp --help
```

- `xlabels-cli` accepts a tool name, `--dir`, and the folder path. Pipe one JSON object to standard input.
- `xlabels-mcp` starts the MCP server. It waits for a client on standard input. Starting it without `--dir` prints usage instructions.

For example, from the client directory in a POSIX shell, run `npx --offline xlabels-cli generate_labels_pdf --dir "Label jobs" < ../xlabels-mcp/example.json`. In PowerShell use `Get-Content -Raw ../xlabels-mcp/example.json | npx --offline xlabels-cli generate_labels_pdf --dir "Label jobs"`.

## Connect an MCP client

Use a client that can launch a local stdio process. Replace both paths below with absolute paths. Use forward slashes on Windows. No remote endpoint is provided.

```json
{
  "mcpServers": {
    "xlabels": {
      "command": "node",
      "args": ["/path/to/xlabels-mcp/bin/mcp.mjs", "--dir", "/path/to/jobs"]
    }
  }
}
```

Try asking your client to create two copies of 0042 and one of 0024 as Code 128, then verify the PDF against those quantities. Keep codes as strings. One job runs at a time.

The registry manifest uses the name `io.github.Andrey71823/xlabels-mcp`. Once the matching npm version is available, a client can launch `npx` with `["-y", "xlabels-mcp@0.2.2", "--dir", "/path/to/Label jobs"]`. Keep the directory in one argument. For the CLI, explicitly select the other executable with `npx --package=xlabels-mcp@0.2.2 xlabels-cli --help`. Check the package name, version and GitHub repository before installing.

## Four tools

Use the same JSON inputs with the CLI and MCP.

| Tool | Example input |
| --- | --- |
| generate_labels_pdf | `{"labels":[{"code":"0042","qty":2},{"code":"0024"}],"widthMm":58,"heightMm":40}` |
| generate_thermal_zpl | `{"labels":{"first":"BIN-0001","count":20},"dpi":300}` |
| crop_label_pdf | `{"file":"sheet.pdf","mode":"5160","skipBlank":true,"limit":3}` |
| verify_label_pdf | `{"file":"labels.pdf","expected":[{"code":"0042","qty":2},{"code":"0024"}]}` |

- Generate one label per page or ZPL II format. Defaults are 58 × 40 mm and 203 dpi. Use 203 or 300 dpi. Codes start with an ASCII letter or digit and may include spaces and `_./+-`. Maximum length is 48 characters, subject to print width. ZPL output stays in a file. Test your printer before a batch.
- In v0.2.2, landscape crops rotate 90° when that improves the fit on the target roll by more than 5%. The source target keeps its original orientation. File names can include parentheses, for example `shipping (1).pdf`.
- Crop modes are `auto`, `full`, `top`, `bottom`, `5160` (US Letter 30-up), `a4-40`, `a4-24` and `a4-21`. Targets are `source`, `4x6`, `100x150`, `2.25x1.25` and `58x40`. Grid slots count from 1, left to right, across all sheets. `startCell` sets the first eligible slot. `limit` counts selected labels. Inspect the returned `selected` list and preview the output, especially for faint scans or unusual layouts. Set `skipBlank` to false for manual selection. Crops use 300 dpi raster pixels and omit annotations. Review anything sensitive before sharing.
- Verify checks one label per page. Without `expected`, a readable duplicate can pass. By default, the first copies consume expected quantities in any order. Extra occurrences appear in `unexpectedPages`. A successful digital scan cannot certify a printed label.
- With `ordered: true`, supply `expected` in print order. Quantities expand in place, so two copies of 0042 followed by one of 0024 means pages 1 and 2 should both contain 0042. The new `wrongOrderPages` field identifies readable mismatches within the expected sequence. Unreadable pages, multiple codes and extra pages have their own fields. A page can be both unexpected and out of position. Leave the option off if the printer intentionally sorts the job differently.

## Tracking and routing codes on one label

Suppose a 4×6 label has tracking number `1Z999AA10123456784` and a smaller code `42010001`. Check the tracking number alone.

```json
{"file":"shipping.pdf","expected":[{"code":"1Z999AA10123456784"}]}
```

Version 0.2.1 counts this as one label and lists page 1 in `auxiliaryPages`. Automatic recognition requires a 4×6 inch or 100×150 mm page (within 1 mm), exactly two Code 128 symbols, one expected tracking number (`1Z`, six uppercase letters or digits, ten digits) and one `420` plus five digits outside the order. Check the destination and postage separately with the carrier.

For other layouts, supply exact additional values you recognize. For example, `{"file":"shipping.pdf","expected":[{"code":"0042"}],"auxiliaryCodes":["SORT-07"]}` accepts `0042` beside `SORT-07`. This list replaces automatic recognition and applies to every page. Use `[]` to require a single symbol per page. Keep these values separate from the order. Use up to 500 printable ASCII strings of 1–256 characters each, without leading spaces.

The report flags unresolved pages in `multiplePages` and returns `ok: false`. This includes two matching symbols on the same page, unknown extras, or eight or more decoded symbols. Without an order, multiple symbols always need review. Some scans combine identical Code 128 symbols into one bounding box. A blank band of 2 mm or more across those bars triggers a review. Visually check damaged or faint labels because a scan can miss symbols. The report omits all decoded values.

## Limits and privacy

Use only trusted documents in a private working folder. The tools use local dependencies and create new randomly named files. They accept simple PDF basenames up to 32 MiB and batches up to 500 pages or labels. Page dimensions, raster size and intermediate output size are bounded. Blank detection is a heuristic. Keep your originals.

The server exposes no network listener. A connected client can request processing of PDFs in the job directory and may send tool arguments and results to its provider. Reports omit scanned values. Use the CLI for sensitive data and remove job files when finished. Never give a client access to a general downloads folder or a directory with secrets.

## Reproduce the check

`npm test` covers tracking and routing labels, quantities, sparse sheets, upper and lower crops, input restrictions and the CLI. `npm run test:500` starts an actual stdio client, creates and reads 500 synthetic labels, then repeats with a blank on page 18 and a duplicate on page 204. Two expected values should be missing.

MIT license. See [LICENSE](LICENSE).
