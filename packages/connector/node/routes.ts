import { createHmac, createPrivateKey, randomBytes, sign, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { writeStaffPass } from "@usewisp/embed-protocol/backOfficeKey";
import { z } from "zod";
import { publicRoutes, staffHeader, staffRoutes } from "../src/connectorRoutes.js";
import { staffToolsOf } from "../src/pack.js";
import { publicRequestSchema } from "../src/contract.js";
import { BusinessRefusal } from "./business.js";
import type { Business, StaffMember } from "./business.js";
import type { Engine } from "./engine.js";
import { Unconfirmed } from "./shopLink.js";
import type { ShopLink } from "./shopLink.js";

export interface StaffSigning {
  keyID: string;
  assistantID: string;
  privateKey: string;
}

export interface ConnectorSettings {
  business: Business;
  engine: Engine;
  siteOrigin: string;
  secret: string;
  serviceURL: string;
  signing?: StaffSigning;
  link?: ShopLink;
  /** Sends what an approved change left to send. */
  deliver?: () => Promise<void>;
}

const maxBody = 64 * 1024;
const windowMs = 60_000;
const perVisitor = 30;
const forEveryone = 600;
const argumentsSchema = z.object({ arguments: z.record(z.string(), z.unknown()).default({}), locale: z.enum(["en", "fr"]).default("en"), previousID: z.uuid().or(z.literal("")).default("") });
const proposalRequestSchema = z.object({ tool: z.string(), arguments: z.record(z.string(), z.unknown()) });
const valuesSchema = z.object({ values: z.record(z.string(), z.union([z.string(), z.number()])) });
const signInSchema = z.object({ staffID: z.string() });

class HTTPError extends Error {
  constructor(
    readonly status: number,
    code: string,
  ) {
    super(code);
  }
}

async function bodyOf(request: IncomingMessage): Promise<unknown> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of request as AsyncIterable<Buffer>) {
    size += part.length;
    if (size > maxBody) {
      throw new HTTPError(413, "tooLarge");
    }
    parts.push(part);
  }
  try {
    return JSON.parse(Buffer.concat(parts).toString("utf8") || "{}");
  } catch {
    throw new HTTPError(400, "badRequest");
  }
}

function createLimiter(maximum: number): (key: string) => boolean {
  const counts = new Map<string, { since: number; count: number }>();
  return (key) => {
    const now = Date.now();
    const found = counts.get(key);
    if (!found || now - found.since > windowMs) {
      counts.delete(key);
      counts.set(key, { since: now, count: 1 });
      if (counts.size > 5000) {
        counts.delete(counts.keys().next().value ?? "");
      }
      return true;
    }
    found.count += 1;
    return found.count <= maximum;
  };
}

/*
 * Serves one business over the connector contract under one base path. The
 * example back offices sign their staff in with a list of names, which
 * stands for the sign-in of a real back office: everything after it is the
 * contract. A staff route needs the cookie of a staff member, and a change
 * needs a request that only a page of this same site can send.
 */
export function createConnector(settings: ConnectorSettings): (request: IncomingMessage, response: ServerResponse, path: string) => Promise<void> {
  const { business, engine, link } = settings;
  const change = async <T>(author: string, work: () => T): Promise<T> => {
    let result: T;
    if (link) {
      result = await link.change(author, work);
    } else {
      result = work();
    }
    await settings.deliver?.();
    return result;
  };
  const cookieName = `wispStaff-${business.key}`;
  const visitorLimit = createLimiter(perVisitor);
  const totalLimit = createLimiter(forEveryone);
  const seal = (staffID: string) => createHmac("sha256", settings.secret).update(`${business.key}:${staffID}`).digest("base64url");

  const staffOf = (request: IncomingMessage): StaffMember => {
    const cookies = Object.fromEntries((request.headers.cookie ?? "").split("; ").map((pair) => pair.split("=") as [string, string]));
    const [staffID = "", presented = ""] = decodeURIComponent(cookies[cookieName] ?? "").split(".");
    const expected = Buffer.from(seal(staffID));
    const given = Buffer.from(presented);
    const member = business.staff.find((entry) => entry.staffID === staffID);
    if (!member || given.length !== expected.length || !timingSafeEqual(given, expected)) {
      throw new HTTPError(401, "signInNeeded");
    }
    return member;
  };

  const mustBeOwnPage = (request: IncomingMessage) => {
    if (request.headers.origin !== settings.siteOrigin || request.headers[staffHeader] !== "1") {
      throw new HTTPError(403, "forbidden");
    }
  };

  const staffPass = async (staff: StaffMember) => {
    const { signing } = settings;
    if (!signing) {
      throw new HTTPError(503, "notConnected");
    }
    const issuedAt = Math.floor(Date.now() / 1000);
    const key = createPrivateKey(signing.privateKey);
    const pass = await writeStaffPass({ v: 1, passID: randomBytes(32).toString("base64url"), keyID: signing.keyID, assistantID: signing.assistantID, endUserID: `staff-${staff.staffID}`, issuedAt, expiresAt: issuedAt + 60 }, (message) => sign(null, message, key));
    return { pass };
  };

  const office = (staff: StaffMember) => ({
    office: { ...engine.office(staff), business: { key: business.key, name: business.name, theme: business.theme, siteURL: settings.siteOrigin }, shared: (link?.tied() && { name: "WooCommerce", connected: link.connected() }) || undefined },
    assistant: settings.signing && { assistantID: settings.signing.assistantID, serviceURL: settings.serviceURL, name: business.pack.staff.name, welcome: business.pack.staff.welcome, questions: business.pack.staff.questions, tools: staffToolsOf(business.pack).map(({ name, level }) => ({ name, level })) },
  });

  const answerPublic = async (request: IncomingMessage, path: string): Promise<unknown> => {
    if (!totalLimit("all") || !visitorLimit(request.socket.remoteAddress ?? "")) {
      throw new HTTPError(429, "tooManyRequests");
    }
    if (request.method !== "POST" || request.headers.origin !== settings.siteOrigin) {
      throw new HTTPError(403, "forbidden");
    }
    const body = await bodyOf(request);
    if (path === publicRoutes.requests) {
      const asked = publicRequestSchema.parse(body);
      return { done: await change("A visitor", () => engine.publicRequest(asked)) };
    }
    await link?.refresh();
    const { arguments: args, locale, previousID } = argumentsSchema.parse(body);
    if (path.startsWith(`${publicRoutes.cards}/`)) {
      return engine.publicCard(path.slice(publicRoutes.cards.length + 1), args, { locale, previousID });
    }
    return engine.publicRead(path.slice(publicRoutes.tools.length + 1), args);
  };

  const answerStaff = async (request: IncomingMessage, response: ServerResponse, path: string): Promise<unknown> => {
    if (path === "signin") {
      mustBeOwnPage(request);
      const { staffID } = signInSchema.parse(await bodyOf(request));
      if (!business.staff.some((entry) => entry.staffID === staffID)) {
        throw new HTTPError(401, "signInNeeded");
      }
      response.setHeader("set-cookie", `${cookieName}=${staffID}.${seal(staffID)}; Path=/office; HttpOnly; SameSite=Strict`);
      return {};
    }
    if (path === "people") {
      return { business: business.name, theme: business.theme, people: business.staff.map(({ staffID, name, role }) => ({ staffID, name, role })) };
    }
    const staff = staffOf(request);
    const [section = "", second = "", third = ""] = path.split("/");
    if (request.method === "GET") {
      await link?.refresh();
      if (section === "office") {
        return office(staff);
      }
      if (section === staffRoutes.attention) {
        return { attention: business.attention(engine.data()) };
      }
      if (section === staffRoutes.log) {
        return { log: engine.office(staff).log };
      }
      if (section === staffRoutes.proposals) {
        return engine.proposal(second, staff);
      }
      throw new HTTPError(404, "notFound");
    }
    mustBeOwnPage(request);
    if (section === "signout") {
      response.setHeader("set-cookie", `${cookieName}=; Path=/office; HttpOnly; SameSite=Strict; Max-Age=0`);
      return {};
    }
    if (section === "reset") {
      if (link) {
        await link.reset();
        return {};
      }
      engine.reset();
      return {};
    }
    if (section === staffRoutes.session) {
      return staffPass(staff);
    }
    const body = await bodyOf(request);
    if (section === staffRoutes.tools) {
      await link?.refresh();
      return engine.read(second, argumentsSchema.parse(body).arguments);
    }
    if (section === staffRoutes.log && third === "undo") {
      return change(staff.name, () => engine.undo(second, staff));
    }
    if (section === staffRoutes.proposals && second === "") {
      const asked = proposalRequestSchema.parse(body);
      return change(staff.name, () => engine.propose(asked.tool, asked.arguments, staff));
    }
    if (section === staffRoutes.proposals && third === "apply") {
      const { values } = valuesSchema.parse(body);
      return change(staff.name, () => engine.apply(second, values, staff));
    }
    if (section === staffRoutes.proposals && third === "again") {
      return change(staff.name, () => engine.again(second, staff));
    }
    if (section === staffRoutes.proposals && third === "refuse") {
      return change(staff.name, () => engine.refuse(second, staff));
    }
    throw new HTTPError(404, "notFound");
  };

  const send = (response: ServerResponse, status: number, body: unknown) => {
    response.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" });
    response.end(JSON.stringify(body));
  };

  return async (request, response, path) => {
    try {
      if (path === publicRoutes.alive) {
        send(response, 200, {});
        return;
      }
      if (path.startsWith("public/")) {
        send(response, 200, await answerPublic(request, path));
        return;
      }
      send(response, 200, await answerStaff(request, response, path));
    } catch (error) {
      if (error instanceof HTTPError) {
        send(response, error.status, { error: error.message });
      } else if (error instanceof Unconfirmed) {
        send(response, 503, { error: error.message });
      } else if (error instanceof BusinessRefusal) {
        send(response, 422, { error: error.message });
      } else if (error instanceof z.ZodError) {
        send(response, 400, { error: "badRequest" });
      } else {
        send(response, 500, { error: "internalError" });
      }
    }
  };
}
