import { useQuery } from "@tanstack/react-query";
import { api } from "../api/client";
import type { Pack } from "../api/types";

export function usePacks(enabled = true) {
  return useQuery({ queryKey: ["packs"], queryFn: async () => (await api.packs()).packs, enabled });
}

/** The pack new media goes to when nothing else is chosen: "default" if there is one, else the first. */
export function pickDefaultPack(packs: Pick<Pack, "id">[] | undefined): string {
  return packs?.find((p) => p.id === "default")?.id ?? packs?.[0]?.id ?? "";
}
