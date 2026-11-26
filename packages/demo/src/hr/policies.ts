/* The handbook pages the portal shows: the same files the Assistant's Knowledge Base is built from. */
import expenses from "../../knowledge-hr/expenses.md?raw";
import remoteWork from "../../knowledge-hr/remote-work.md?raw";
import sickLeave from "../../knowledge-hr/sick-leave.md?raw";
import timeOff from "../../knowledge-hr/time-off.md?raw";

export interface Policy {
  id: string;
  title: string;
  about: string;
  text: string;
}

export const policies: Policy[] = [
  { id: "time-off", title: "Time off", about: "Annual leave, probation, sabbatical", text: timeOff },
  { id: "remote-work", title: "Remote work", about: "Office days, working from abroad", text: remoteWork },
  { id: "expenses", title: "Expenses and budgets", about: "Approvals, travel, learning", text: expenses },
  { id: "sick-leave", title: "Sick leave", about: "Notes, illness during leave", text: sickLeave },
];
