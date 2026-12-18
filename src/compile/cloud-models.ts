/** Cloud owns the concrete IDs. Never forward a Cloud project key to a configurable origin. */
export const AI_ROOT = "https://console.praecise.cloud/api/models";
export const AI_CHAT = AI_ROOT + "/v1"; // no-v1: third-party (OpenAI-compatible wire)
export const onPraeciseAI = (url: string) => url.replace(/\/+$/, "") === AI_CHAT;
