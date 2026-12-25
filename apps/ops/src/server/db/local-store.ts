import type { OpsStore } from "../../contracts/ops-types";
import { metrics } from "./metrics";
import { deletePack, getPack, listPacks, saveDraft, updatePacks } from "./packs";
import { acquireSession, finishSession } from "./sessions";

export const localStore: OpsStore = {
  list: listPacks,
  get: getPack,
  saveDraft,
  update: updatePacks,
  remove: deletePack,
  metrics,
  acquireSession,
  finishSession,
};
