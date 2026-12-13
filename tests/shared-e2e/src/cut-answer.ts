import { createServer, request as sendUpstream } from "node:http";
import type { AddressInfo } from "node:net";
import type { Page, Request } from "@playwright/test";

/**
 * Cuts the connection in the middle of the app's answer to every request
 * `match` picks: the browser gets the status, the headers and the first half
 * of the body. Playwright can only abort a request before its answer, so the
 * request goes through a local server that closes the socket. Returns what
 * stops that server.
 */
export async function cutAnswers(
  page: Page,
  match: (request: Request) => boolean,
): Promise<() => void> {
  const server = createServer((request, response) => {
    const app = new URL(String(request.headers["x-e2e-origin"]));
    const upstream = sendUpstream(
      new URL(request.url ?? "/", app),
      {
        method: request.method,
        headers: {
          ...request.headers,
          host: app.host,
          "accept-encoding": "identity",
        },
      },
      (answer) => {
        const chunks: Buffer[] = [];
        answer.on("data", (chunk: Buffer) => chunks.push(chunk));
        answer.on("end", () => {
          const body = Buffer.concat(chunks);
          const headers = { ...answer.headers };
          delete headers["content-length"];
          delete headers["transfer-encoding"];
          delete headers.connection;
          response.writeHead(answer.statusCode ?? 500, headers);
          response.write(body.subarray(0, Math.ceil(body.length / 2)), () =>
            setTimeout(() => response.destroy(), 100),
          );
        });
      },
    );
    request.pipe(upstream);
  });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const { port } = server.address() as AddressInfo;

  await page.route("**/*", (route) => {
    const request = route.request();
    if (!match(request)) return route.fallback();
    const url = new URL(request.url());
    return route.continue({
      url: `http://localhost:${port}${url.pathname}${url.search}`,
      headers: { ...request.headers(), "x-e2e-origin": url.origin },
    });
  });
  return () => server.close();
}
