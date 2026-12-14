/* Fernhill People: who is signed in, their leave, the handbook, and the chat docked on the right. */
import type { ReactNode } from "react";
import { RichText } from "../assistant/richText.js";
import { homeURL } from "../site.js";
import { balanceOf, dayFromNow, inProbation, people, probationEnd, requestsOf, showPolicy, signInAs, tenureText, usePortal, withdrawRequest } from "./hr.js";
import type { LeaveRequest, Person } from "./hr.js";
import { dayText } from "./hrCase.js";
import { policies } from "./policies.js";
import type { Policy } from "./policies.js";

function initials(person: Person): string {
  return person.fullName
    .split(" ")
    .map((part) => part[0])
    .join("");
}

/* The facts the page's backend hands the Assistant as prompt variables. */
function factsOf(person: Person): string[] {
  const facts = [person.role, `${person.office} office`, `${tenureText(person)} at Fernhill`];
  if (inProbation(person)) {
    facts.push(`In probation until ${dayText(probationEnd(person))}`);
  }
  if (person.reports > 0) {
    facts.push(`Manages a team of ${person.reports}`);
  }
  return facts;
}

function PersonButton({ person, on }: { person: Person; on: boolean }) {
  let className = "fhPerson";
  if (on) {
    className += " on";
  }
  return (
    <button type="button" className={className} aria-pressed={on} onClick={() => signInAs(person.key)}>
      <span className="fhAvatar">{initials(person)}</span>
      <span>
        <b>{person.firstName}</b>
        <small>{person.role}</small>
      </span>
    </button>
  );
}

function RequestRow({ request, today }: { request: LeaveRequest; today: string }) {
  const waiting = request.status !== "approved";
  let status: string = request.status;
  if (request.lastDay < today) {
    status = "taken";
  }
  let className = "fhRequest";
  if (waiting) {
    className += " fhWaiting";
  }
  return (
    <li className={className}>
      <span className="fhDates">
        {dayText(request.firstDay)} – {dayText(request.lastDay)}
      </span>
      <span className="fhDays">{request.days} d</span>
      <span className="fhNote">{request.note}</span>
      <span className="fhStatus">{status}</span>
      {waiting && (
        <button type="button" onClick={() => withdrawRequest(request.id)}>
          Withdraw
        </button>
      )}
    </li>
  );
}

/* A handbook page: "## " lines are headings, the rest is paragraphs and lists. */
function Reader({ policy }: { policy: Policy }) {
  const sections = policy.text
    .split(/\n(?=## )/)
    .slice(1)
    .map((section) => {
      const [heading = "", ...rest] = section.split("\n");
      return { heading: heading.slice(3), text: rest.join("\n") };
    });
  return (
    <article className="fhReader">
      <button type="button" className="fhBack" onClick={() => showPolicy(undefined)}>
        ← Handbook
      </button>
      <h2>{policy.title}</h2>
      {sections.map((section) => (
        <section key={section.heading}>
          <h3>{section.heading}</h3>
          <RichText text={section.text} />
        </section>
      ))}
    </article>
  );
}

export function HrApp({ chat }: { chat: ReactNode }) {
  const portal = usePortal();
  const person = people.find((candidate) => candidate.key === portal.person) ?? (people[0] as Person);
  const balance = balanceOf(person);
  const today = dayFromNow(0);
  const open = policies.find((policy) => policy.id === portal.policy);
  return (
    <div className="fh">
      <header className="fhTop">
        <a className="fhBrand" href={homeURL} title="All demos">
          fernhill<i>people</i>
        </a>
        <span className="fhAs">Signed in as</span>
        {people.map((candidate) => (
          <PersonButton key={candidate.key} person={candidate} on={candidate.key === person.key} />
        ))}
        <a className="fhAll" href={homeURL}>
          ← All demos
        </a>
      </header>
      <main className="fhMain">
        <section className="fhHello">
          <h1>Hi {person.firstName}.</h1>
          <p className="fhKnows">What the assistant knows about you</p>
          <ul className="fhFacts">
            {factsOf(person).map((fact) => (
              <li key={fact}>{fact}</li>
            ))}
          </ul>
        </section>
        <section className="fhCard fhLeave">
          <h2>Time off</h2>
          <p className="fhLeft">
            <b>{balance.remaining}</b> days left of {balance.allowance}
          </p>
          <div className="fhMeter" aria-hidden="true">
            <span className="fhTaken" style={{ flexGrow: balance.taken }} />
            <span className="fhPlanned" style={{ flexGrow: balance.planned }} />
            <span style={{ flexGrow: balance.remaining }} />
          </div>
          <p className="fhLegend">
            <span className="fhTaken" /> {balance.taken} taken <span className="fhPlanned" /> {balance.planned} planned
          </p>
          <ul className="fhRequests">
            {requestsOf(person).map((request) => (
              <RequestRow key={request.id} request={request} today={today} />
            ))}
          </ul>
        </section>
        <section className="fhCard fhHandbook">
          {open && <Reader policy={open} />}
          {!open && (
            <>
              <h2>Handbook</h2>
              <p className="fhHint">The assistant answers from these pages.</p>
              <div className="fhPages">
                {policies.map((policy) => (
                  <button key={policy.id} type="button" className="fhPage" onClick={() => showPolicy(policy.id)}>
                    <b>{policy.title}</b>
                    <small>{policy.about}</small>
                    <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true">
                      <path d="M6.75 13.5L11.25 9L6.75 4.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                  </button>
                ))}
              </div>
            </>
          )}
        </section>
      </main>
      <div className="fhChat">{chat}</div>
    </div>
  );
}
