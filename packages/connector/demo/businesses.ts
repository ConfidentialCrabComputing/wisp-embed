import type { Business } from "../node/business.js";
import { bobBusiness } from "./bob.js";
import { f8Business } from "./f8.js";
import { lawBusiness } from "./law.js";
import { nocesBusiness } from "./noces.js";
import { orbitBusiness } from "./orbit.js";
import { vetBusiness } from "./vet.js";

export const businesses: Business[] = [f8Business, bobBusiness, nocesBusiness, orbitBusiness, vetBusiness, lawBusiness];
