import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * Stands in for wago.tools over real HTTP, so the real client fetches and
 * parses the CSV: each table at `<base>/<Table>/csv`, built from rows given
 * as objects. A table not set answers 404.
 */
export class FakeWago {
  readonly tables = new Map<string, Record<string, string | number>[]>();
  /** Requested table names, in order. */
  readonly requests: string[] = [];
  /** Status to answer with instead of the table, by table name. */
  readonly faults = new Map<string, number>();
  private server?: Server;

  async start(): Promise<string> {
    this.server = createServer((request, response) => {
      const table = /^\/db2\/([A-Za-z]+)\/csv$/.exec(request.url ?? '')?.[1] ?? '';
      this.requests.push(table);

      const fault = this.faults.get(table);
      const rows = this.tables.get(table);
      if (fault || !rows) {
        response.writeHead(fault ?? 404, { 'content-type': 'text/plain' });
        response.end('not here');
        return;
      }

      response.writeHead(200, { 'content-type': 'text/csv' });
      response.end(toCsv(rows));
    });

    await new Promise<void>((resolve) => this.server!.listen(0, '127.0.0.1', resolve));
    const { port } = this.server.address() as AddressInfo;

    return `http://127.0.0.1:${port}/db2`;
  }

  async stop(): Promise<void> {
    await new Promise<void>((resolve) =>
      this.server ? this.server.close(() => resolve()) : resolve(),
    );
  }
}

/** Rows to CSV with every field quoted, as wago.tools quotes text. */
export function toCsv(rows: Record<string, string | number>[]): string {
  const header = Object.keys(rows[0] ?? {});
  const quote = (value: string | number) => `"${String(value).replaceAll('"', '""')}"`;

  return [
    header.join(','),
    ...rows.map((row) => header.map((key) => quote(row[key] ?? '')).join(',')),
  ]
    .join('\r\n')
    .concat('\r\n');
}
