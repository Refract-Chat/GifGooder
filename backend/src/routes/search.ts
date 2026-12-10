import { Router } from "express";
import type { Catalog } from "../catalog/catalog.js";
import { searchQuery, toMediaItem } from "../catalog/schema.js";
import { parse } from "../http.js";

export function searchRoutes(catalog: Catalog, baseUrl: string): Router {
  const r = Router();
  r.get("/search", async (req, res) => {
    const query = parse(searchQuery, req.query);
    const page = await catalog.search(query);
    res.json({
      query: query.q,
      results: page.results.map((m) => toMediaItem(m, baseUrl)),
      total: page.total,
      next: page.next,
    });
  });
  return r;
}
