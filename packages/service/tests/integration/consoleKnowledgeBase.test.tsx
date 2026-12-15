import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import pg from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { call, secretOf } from "../helpers/api.js";
import {
  knowledgeBasePath,
  readKnowledgeBase,
  startConsoleService,
  uploadAsBackend,
} from "../helpers/consoleService.js";
import type {
  ConsoleService,
  KnowledgeBase,
} from "../helpers/consoleService.js";
import { helpCenter } from "../helpers/knowledge.js";
import { databaseURL, waitFor as poll } from "../helpers/stack.js";

const clerk = vi.hoisted(() => ({
  organizationID: "",
  getToken: async (_options: {
    template: string;
    organizationId?: string;
  }): Promise<string | null> => null,
}));

vi.mock("@clerk/react", async () => (await import("../helpers/clerkMock.js")).signedInClerk(clerk));
const { Console, memberTokenTemplate } =
  await import("@wisp-embed/console/console");

const documentMarker = "Console-Document-Marker-8d1f";
const database = new pg.Pool({ connectionString: databaseURL });
let service: ConsoleService;

beforeAll(async () => {
  service = await startConsoleService();
  clerk.organizationID = service.clerkOrganizationID;
  clerk.getToken = async (options) => {
    expect(options).toEqual({
      template: memberTokenTemplate,
      organizationId: clerk.organizationID,
    });
    return service.memberToken(clerk.organizationID);
  };
});

afterEach(() => {
  cleanup();
});

afterAll(async () => {
  await service.close();
  await database.end();
});

function basePath(): string {
  return knowledgeBasePath(service);
}

function knowledgeBase(): Promise<KnowledgeBase> {
  return readKnowledgeBase(service);
}

function uploadByBackend(name: string, content: string): Promise<string> {
  return uploadAsBackend(service, name, content);
}

function openKnowledgeBase(): () => void {
  window.history.replaceState(
    null,
    "",
    `/assistants/${service.stack.assistant.assistantID}/knowledge-base`,
  );
  const page = () => (
    <Console
      serviceURL={service.stack.service.url}
      fetch={service.browserFetch}
    />
  );
  const view = render(page());
  return () => view.rerender(page());
}

async function loaded(): Promise<void> {
  await waitFor(
    () =>
      expect(
        screen.queryByRole("status", { name: "Loading the Console" }),
      ).toBeNull(),
    { timeout: 10_000 },
  );
}

async function find(text: string | RegExp, timeout = 10_000): Promise<HTMLElement> {
  await loaded();
  return screen.findByText(text, undefined, { timeout });
}

async function choose(name: string, content: string, type = ""): Promise<void> {
  fireEvent.change(await screen.findByLabelText("Files to upload"), {
    target: { files: [new File([content], name, { type })] },
  });
}

async function upload(name: string, content: string): Promise<void> {
  await choose(name, content);
  const button = screen.getByRole("button", {
    name: "Upload",
  }) as HTMLButtonElement;
  await waitFor(() => expect(button.disabled).toBe(false));
  fireEvent.click(button);
}

function remove(name: string): void {
  fireEvent.click(screen.getByRole("button", { name: `Delete ${name}` }));
  fireEvent.click(screen.getByRole("button", { name: "Confirm delete" }));
}

describe("the Console's Knowledge Base against the service", () => {
  it("uploads a file, shows it go from indexing to indexed, then deletes it, and the revision rises", async () => {
    openKnowledgeBase();
    await find("No files yet.");
    const before = (await knowledgeBase()).revision;
    await upload("help-center.md", `${helpCenter}\n\n${documentMarker}`);
    await find("Uploaded help-center.md. The service is indexing it.");
    await find("Indexing");
    await find("Indexed", 30_000);
    const indexed = await knowledgeBase();
    expect(indexed.revision).toBeGreaterThan(before);
    expect(indexed.files.map((file) => [file.name, file.state])).toEqual([
      ["help-center.md", "indexed"],
    ]);
    const passages = indexed.files[0]?.passageCount ?? 0;
    expect(passages).toBeGreaterThan(0);
    const row = within(screen.getByRole("table", { name: "Knowledge Base files" })).getByText("help-center.md").closest("tr");
    expect(row?.querySelector(".passage-count")?.textContent).toBe(`Passages ${new Intl.NumberFormat("en-GB").format(passages)}`);
    remove("help-center.md");
    await find("Deleted help-center.md.");
    await find("No files yet.");
    const deleted = await knowledgeBase();
    expect(deleted.files).toEqual([]);
    expect(deleted.revision).toBeGreaterThan(indexed.revision);
    expect(document.body.textContent).not.toContain(documentMarker);
  }, 60_000);

  it("marks an indexed file in which the service found no text", async () => {
    openKnowledgeBase();
    await find("No files yet.");
    await upload("scan.html", "<html><body><img src=\"scan.png\" alt=\"\"></body></html>");
    await find("No usable text", 30_000);
    expect(screen.getByText("The Assistant cannot use this file.")).toBeTruthy();
    const listed = await knowledgeBase();
    expect(listed.files.map((file) => [file.name, file.state, file.passageCount])).toEqual([["scan.html", "indexed", 0]]);
    remove("scan.html");
    await find("No files yet.");
  }, 60_000);

  it("refuses unsupported formats and large files, shows the service's refusal, and keeps a failed file with only a delete action", async () => {
    openKnowledgeBase();
    await find("No files yet.");
    await choose("report.pdf", "%PDF-1.7", "application/pdf");
    await find(/This file format is not supported/);
    await choose("large.txt", "x".repeat(5 * 1024 * 1024 + 1));
    await find("This file is larger than 5 MB. Upload a smaller file.");
    await upload("control.md", "Bell \u0007 character");
    await find(
      "The service refused the file. Control characters other than tab, line feed and carriage return are not allowed",
    );
    const fileID = await uploadByBackend(
      "broken.md",
      "# Broken\n\nThis file fails.",
    );
    await database.query(
      "UPDATE knowledge_files SET state = 'failed', passages = NULL, vectors = NULL, passage_count = 0 WHERE file_id = $1",
      [fileID],
    );
    fireEvent.click(screen.getByRole("button", { name: "Reload list" }));
    await find("Indexing failed");
    expect(screen.queryByRole("button", { name: /retry/i })).toBeNull();
    remove("broken.md");
    await find("Deleted broken.md.");
    expect((await knowledgeBase()).files).toEqual([]);
  });

  it("reconciles lost upload and deletion responses by reading the list, and treats a 404 resend as deleted", async () => {
    openKnowledgeBase();
    await find("No files yet.");
    service.loseNextResponse();
    await upload("lost.md", "# Lost\n\nThe answer to this upload is lost.");
    await find("The service confirmed the upload of lost.md.");
    await find("Indexed", 30_000);
    const stored = await database.query(
      "SELECT 1 FROM knowledge_files WHERE assistant_id = $1",
      [service.stack.assistant.assistantID],
    );
    expect(stored.rows).toHaveLength(1);
    const before = (await knowledgeBase()).revision;
    service.loseNextResponse();
    remove("lost.md");
    await find("Deleted lost.md.");
    expect(await knowledgeBase()).toEqual({ revision: before + 1, files: [] });

    const staleID = await uploadByBackend(
      "stale.md",
      "# Stale\n\nThe backend deletes this file first.",
    );
    fireEvent.click(screen.getByRole("button", { name: "Reload list" }));
    await find("stale.md");
    expect(
      (
        await call(
          service.stack.service.url,
          "DELETE",
          `${basePath()}/files/${staleID}`,
          { key: service.stack.key },
        )
      ).status,
    ).toBe(204);
    remove("stale.md");
    await find("Deleted stale.md.");
    await find("No files yet.");
  }, 60_000);

  it("sends only sealed frames for uploads: no document marker, Member token or API key appears outside the channel", async () => {
    expect(service.exchanges.length).toBeGreaterThan(0);
    const secrets = [
      documentMarker,
      "help-center.md",
      ...service.tokens,
      service.stack.key,
      secretOf(service.stack.key),
    ];
    for (const exchange of service.exchanges) {
      expect(new URL(exchange.url).pathname).toMatch(
        /^\/v1\/(handshake|c\/[^/]+)$/,
      );
      expect(Object.keys(exchange.headers)).not.toContain("authorization");
      const visible = `${exchange.url} ${JSON.stringify(exchange.headers)} ${exchange.body} ${await exchange.response}`;
      for (const secret of secrets) {
        expect(visible).not.toContain(secret);
      }
    }
  });

  it("drops the previous Organization's polls and pending upload result after a switch, and opens /assistants", async () => {
    const fileID = await uploadByBackend(
      "forever.md",
      "# Forever\n\nThis file stays indexing.",
    );
    await database.query(
      "UPDATE knowledge_files SET state = 'indexing', passages = NULL, vectors = NULL, passage_count = 0 WHERE file_id = $1",
      [fileID],
    );
    const rerender = openKnowledgeBase();
    await find("Indexing");
    await choose("pending.md", `# Pending\n\n${"x".repeat(64 * 1024)}`);
    await waitFor(() =>
      expect(
        (screen.getByRole("button", { name: "Upload" }) as HTMLButtonElement)
          .disabled,
      ).toBe(false),
    );
    const channels = () =>
      new Set(
        service.exchanges.flatMap(
          (exchange) => /\/v1\/c\/([^/]+)$/.exec(exchange.url)?.[1] ?? [],
        ),
      );
    const upload = service.holdResponse((body) => body.length > 48 * 1024);
    fireEvent.click(screen.getByRole("button", { name: "Upload" }));
    await poll(() => upload.held(), 250);
    await poll(
      async () =>
        (await knowledgeBase()).files.some(
          (file) => file.name === "pending.md",
        ),
      250,
    );
    const old = channels();
    const oldExchanges = () =>
      service.exchanges.filter((exchange) =>
        old.has(/\/v1\/c\/([^/]+)$/.exec(exchange.url)?.[1] ?? ""),
      ).length;
    clerk.organizationID = service.other.clerkOrganizationID;
    try {
      rerender();
      await find("No Assistants yet.");
      expect(window.location.pathname).toBe("/assistants");
      const sent = oldExchanges();
      upload.release();
      await new Promise((resolve) => setTimeout(resolve, 5_000));
      expect(oldExchanges()).toBe(sent);
      expect(screen.queryByText(/pending\.md/)).toBeNull();
      expect(screen.queryByText("forever.md")).toBeNull();
    } finally {
      clerk.organizationID = service.clerkOrganizationID;
    }
  }, 60_000);
});
