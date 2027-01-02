// Provisioning has exactly one possible write: the two inbound webhook
// URLs on an existing US number. There is no number order, call or SMS API.
import { apiOrigin } from "./oauth";
import { usMobile } from "./phone";

export type PhoneSetup = { accountSid: string; number: string; forwardTo: string };
type Credentials = PhoneSetup & { token: string };
type Json = Record<string, unknown>;
const object = (value: unknown): value is Json => !!value && typeof value === "object" && !Array.isArray(value);
const local = /^\+1432(?![2-9]11)[2-9]\d{6}$/;
const account = /^AC[0-9a-f]{32}$/i;
const phone = /^PN[0-9a-f]{32}$/i;

export function setupOrigin() {
  const origin = apiOrigin();
  if (!process.env.CONVEX_SITE_URL || !/^https:\/\/[a-z0-9.-]+$/.test(origin)) return null;
  // Never mix a separately provisioned deployment line with this setup.
  if (process.env.OUTREACH_INBOX_ACCOUNT_SID || process.env.OUTREACH_INBOX_AUTH_TOKEN ||
      process.env.OUTREACH_INBOX_NUMBER || process.env.OUTREACH_INBOX_FORWARD_TO || process.env.OUTREACH_INBOX_BASE_URL)
    return null;
  return origin;
}

export function separateLine({ accountSid, number, forwardTo }: PhoneSetup) {
  if (!local.test(number) || !local.test(forwardTo) || number === forwardTo || !account.test(accountSid)) return false;
  for (const sid of [process.env.TWILIO_ACCOUNT_SID, process.env.RECRUIT_TWILIO_ACCOUNT_SID]) {
    if (sid?.trim().toLowerCase() === accountSid.toLowerCase()) return false;
  }
  for (const n of [process.env.TWILIO_FROM, process.env.RECRUIT_TWILIO_FROM]) {
    if (usMobile(n) === number || usMobile(n) === forwardTo) return false;
  }
  return true;
}

export function validCredentials(input: Credentials) {
  return separateLine(input) && /^[a-f0-9]{32}$/i.test(input.token) &&
    ![process.env.TWILIO_AUTH_TOKEN, process.env.RECRUIT_TWILIO_AUTH_TOKEN].includes(input.token);
}

const empty = (value: unknown) => value === null || value === undefined || value === "";
const untouched = (value: unknown, kind: "voice" | "sms") => empty(value) ||
  (typeof value === "string" && (kind === "voice"
    ? /^https?:\/\/demo\.twilio\.com\/welcome\/voice\/?$/.test(value)
    : /^https?:\/\/demo\.twilio\.com\/welcome\/sms\/reply\/?$/.test(value)));

// Do not follow credentials across redirects, user-supplied URLs or values
// returned in pagination fields. Any ambiguous account or response stops setup.
export function dedicatedLine(input: Credentials, origin: string) {
  if (!validCredentials(input) || setupOrigin() !== origin) throw Error("Invalid dedicated line");
  const base = "https://api.twilio.com/2010-04-01/Accounts/" + input.accountSid;
  const services = "https://messaging.twilio.com/v1/Services?PageSize=1";
  const voiceUrl = origin + "/outreach/inbox/voice";
  const smsUrl = origin + "/outreach/inbox/sms";
  const authorization = "Basic " + btoa(input.accountSid + ":" + input.token);
  async function get(url: string): Promise<Json> {
    const response = await fetch(url, {
      method: "GET", headers: { authorization }, redirect: "error", signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) throw Error("Provider check failed");
    const data: unknown = await response.json();
    if (!object(data)) throw Error("Unexpected provider response");
    return data;
  }
  async function inspect() {
    const info = await get(base + ".json");
    if (info.sid !== input.accountSid || info.status !== "active" || info.type !== "Full") return null;
    // If Twilio returns the primary signing token, do not bind an
    // alternate REST credential that can't verify the incoming signature.
    if (typeof info.auth_token === "string" && /^[0-9a-f]{32}$/i.test(info.auth_token) &&
        info.auth_token !== input.token) return null;
    // Messaging Services may override a number's SMS hook. Require a
    // dedicated account with no services rather than guessing membership.
    const messaging = await get(services);
    if (!Array.isArray(messaging.services) || messaging.services.length ||
        !object(messaging.meta) || messaging.meta.next_page_url !== null) return null;
    const list = await get(base + "/IncomingPhoneNumbers.json?PageSize=2");
    if (list.next_page_uri !== null || !Array.isArray(list.incoming_phone_numbers) ||
        list.incoming_phone_numbers.length !== 1) return null;
    const line: unknown = list.incoming_phone_numbers[0];
    if (!object(line) || typeof line.sid !== "string" || !phone.test(line.sid) ||
        line.account_sid !== input.accountSid || line.phone_number !== input.number ||
        // Some versions omit iso_country. The exact +1432 number is US-only.
        (!empty(line.iso_country) && line.iso_country !== "US") || line.status !== "in-use" ||
        (!empty(line.origin) && line.origin !== "twilio") ||
        (!empty(line.voice_receive_mode) && line.voice_receive_mode !== "voice") ||
        !object(line.capabilities) || line.capabilities.voice !== true ||
        (line.capabilities.SMS ?? line.capabilities.sms) !== true ||
        line.voice_caller_id_lookup !== false ||
        [line.voice_application_sid, line.sms_application_sid, line.trunk_sid,
          line.voice_fallback_url, line.sms_fallback_url, line.status_callback, line.messaging_service_sid].some(v => !empty(v)))
      return null;
    const configured = line.voice_url === voiceUrl && line.voice_method === "POST" &&
      line.sms_url === smsUrl && line.sms_method === "POST";
    if (!configured && (!Object.hasOwn(line, "voice_url") || !Object.hasOwn(line, "sms_url") ||
        !untouched(line.voice_url, "voice") || !untouched(line.sms_url, "sms"))) return null;
    return { phoneSid: line.sid, configured };
  }
  async function attach(phoneSid: string) {
    if (!phone.test(phoneSid)) throw Error("Invalid phone");
    const response = await fetch(base + "/IncomingPhoneNumbers/" + phoneSid + ".json", {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(10000),
      headers: { authorization, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ VoiceUrl: voiceUrl, VoiceMethod: "POST", SmsUrl: smsUrl, SmsMethod: "POST" }).toString(),
    });
    if (!response.ok) throw Error("Update unconfirmed");
  }
  return { inspect, attach };
}
