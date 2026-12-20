import http from "node:http";
import { readFile } from "node:fs/promises";
const page = await readFile(
  new URL("../test/fixtures/page.html", import.meta.url),
);
const server = http.createServer((_request, response) => {
  response.setHeader("Content-Type", "text/html; charset=utf-8");
  response.end(page);
});
server.listen(0, "127.0.0.1", () =>
  console.log(
    `Open http://127.0.0.1:${server.address().port}/ in Chrome. Ctrl-C stops this test fixture.`,
  ),
);
for (const signal of ["SIGTERM", "SIGINT"])
  process.once(signal, () => server.close());
