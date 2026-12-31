import { apiClient } from "./apiClient";
import {
  DashboardFilters,
  DashboardStats,
  ListFilters,
  LoginRequest,
  LoginResponse,
  LoginUserData,
  MyPrinter,
  MyProduct,
  Paginated,
  PrintersResponse,
  Scan,
  ScanLocation,
  ScanLocationsResponse,
  ScanType,
  Subscription,
  UserProfile,
  Witomark
} from "./types";

// ============================================================
// Auth
// ============================================================
export const loginUser = async (data: LoginRequest): Promise<LoginResponse> => {
  const response = await apiClient.post("/api/auth/login/", data);
  return response.data;
};

// ============================================================
// Profile — composed from the login response cached in localStorage
// (login stores `user` and `subscription`). No network call.
// ============================================================
export const getProfile = async (): Promise<UserProfile> => {
  const user: LoginUserData | null = JSON.parse(localStorage.getItem("user") || "null");
  const subscription: Subscription | null = JSON.parse(localStorage.getItem("subscription") || "null");

  return {
    username: user?.username ?? "",
    company_name: user?.company_id ?? "",
    company_logo: user?.company_logo ?? null,
    plan: subscription?.subscription_plan ? `${subscription.subscription_plan} Plan` : ""
  };
};

// ============================================================
// Helpers
// ============================================================
const DURATION_MAP: Record<string, string> = {
  "7days": "7d",
  "30days": "30d",
  "90days": "90d",
  custom: "custom"
};

const buildDurationParams = (params: URLSearchParams, filters: DashboardFilters) => {
  const duration = DURATION_MAP[filters.duration || "30days"] || "30d";
  params.set("duration", duration);
  if (duration === "custom" && filters.startDate && filters.endDate) {
    params.set("date_from", filters.startDate);
    params.set("date_to", filters.endDate);
  }
};

// ============================================================
// Dashboard
// ============================================================
export const getDashboardStats = async (filters: DashboardFilters = {}): Promise<DashboardStats> => {
  const params = new URLSearchParams();
  buildDurationParams(params, filters);
  const response = await apiClient.get(`/api/company/dashboard/stats/?${params.toString()}`);
  return response.data;
};

const REQUEST_CONCURRENCY = 4;

// Loads pages 2..lastPage, a few at a time
const fetchRemainingPages = async <T>(lastPage: number, fetchPage: (page: number) => Promise<T>): Promise<T[]> => {
  const pages: T[] = [];
  for (let page = 2; page <= lastPage; page += REQUEST_CONCURRENCY) {
    const batch = Array.from({ length: Math.min(REQUEST_CONCURRENCY, lastPage - page + 1) }, (_, i) => page + i);
    pages.push(...(await Promise.all(batch.map(fetchPage))));
  }
  return pages;
};

const SCAN_MAX_PAGE_SIZE = 100;

// The endpoint takes one type per request. For several types, any row on page N of the
// combined list is within the first N * page_size rows of its own type, so load that many
// of each, merge by time and cut out the page.
export const getScans = async (filters: DashboardFilters = {}): Promise<Paginated<Scan>> => {
  const types = filters.types ?? ["qr"];
  const page = filters.page ?? 1;
  const pageSize = filters.page_size ?? 20;
  if (types.length === 1) return getScansOfType(types[0], { ...filters, page, page_size: pageSize });

  const needed = page * pageSize;
  const chunk = Math.min(needed, SCAN_MAX_PAGE_SIZE);
  const perType = await Promise.all(
    types.map(async (type) => {
      const fetchPage = (p: number) => getScansOfType(type, { ...filters, page: p, page_size: chunk });
      const first = await fetchPage(1);
      const rest = await fetchRemainingPages(Math.ceil(Math.min(needed, first.count) / chunk), fetchPage);
      return { count: first.count, rows: [first, ...rest].flatMap((r) => r.results) };
    })
  );

  const direction = filters.sort === "oldest" ? 1 : -1;
  const rows = perType
    .flatMap((t) => t.rows)
    .sort((a, b) => direction * (new Date(a.scan_time).getTime() - new Date(b.scan_time).getTime()));
  const count = perType.reduce((sum, t) => sum + t.count, 0);
  return {
    count,
    page,
    page_size: pageSize,
    total_pages: Math.max(1, Math.ceil(count / pageSize)),
    results: rows.slice(needed - pageSize, needed)
  };
};

const getScansOfType = async (type: ScanType, filters: DashboardFilters): Promise<Paginated<Scan>> => {
  const params = new URLSearchParams();
  buildDurationParams(params, filters);
  params.set("type", type);
  if (filters.search) params.set("search", filters.search);
  if (filters.sort === "oldest") params.set("sort", "oldest");
  if (filters.result && filters.result !== "all") params.set("result", filters.result);
  params.set("page", String(filters.page ?? 1));
  params.set("page_size", String(filters.page_size ?? 20));

  const response = await apiClient.get(`/api/company/dashboard/scan-data/?${params.toString()}`);
  return response.data;
};

// ============================================================
// Map view
// ============================================================
// The endpoint returns at most 500 scans a page (newest first). We load every page,
// up to MAX_LOCATION_PAGES per type, so a range with thousands of scans still shows them all.
const LOCATION_PAGE_SIZE = 500;
const MAX_LOCATION_PAGES = 20; // 10,000 scans

export const getScanLocations = async (filters: DashboardFilters = {}): Promise<ScanLocationsResponse> => {
  const perType = await Promise.all((filters.types ?? ["qr"]).map((type) => getScanLocationsOfType(type, filters)));
  return {
    // The backend's totals, so the Dashboard can say when the cap cut scans off
    count: perType.reduce((sum, r) => sum + (r.count ?? r.results.length), 0),
    results: perType.flatMap((r) => r.results)
  };
};

const getScanLocationsOfType = async (type: ScanType, filters: DashboardFilters): Promise<ScanLocationsResponse> => {
  // Same duration params as stats/scan-data, so the map matches the stat cards' range
  const params = new URLSearchParams();
  buildDurationParams(params, filters);
  // The path says "qr" for backward compatibility; `type` picks the marker family
  params.set("type", type);
  params.set("page_size", String(LOCATION_PAGE_SIZE));
  const fetchPage = async (page: number) => {
    params.set("page", String(page));
    const response = await apiClient.get<ScanLocationsResponse>(`/api/company/qr-scan-locations/?${params.toString()}`);
    return response.data;
  };

  const first = await fetchPage(1);
  const totalPages = Math.min(
    first.total_pages ?? Math.ceil((first.count ?? 0) / LOCATION_PAGE_SIZE),
    MAX_LOCATION_PAGES
  );

  const rest = await fetchRemainingPages(totalPages, fetchPage);
  const results = [first, ...rest].flatMap((r) => r.results).map((loc): ScanLocation => ({ ...loc, type }));
  return { ...first, results };
};

// ============================================================
// My Witomarks
// ============================================================
export const getWitomarks = async (filters: ListFilters = {}): Promise<Paginated<Witomark>> => {
  const params = new URLSearchParams();
  if (filters.search) params.set("search", filters.search);
  if (filters.status && filters.status !== "All") params.set("status", filters.status);
  params.set("page", String(filters.page ?? 1));
  params.set("page_size", String(filters.page_size ?? 20));

  const response = await apiClient.get(`/api/fingerprints/witomarks/?${params.toString()}`);
  return response.data;
};

// ============================================================
// My Products
// ============================================================
const PRODUCT_SORT_MAP: Record<string, string> = {
  latest: "newest",
  oldest: "oldest",
  "name-asc": "a-z",
  "name-desc": "z-a"
};

export const getProducts = async (filters: ListFilters = {}): Promise<Paginated<MyProduct>> => {
  const params = new URLSearchParams();
  if (filters.search) params.set("search", filters.search);
  if (filters.sort) params.set("sort", PRODUCT_SORT_MAP[filters.sort] || "newest");
  if (filters.status && filters.status !== "All") params.set("status", filters.status);
  params.set("page", String(filters.page ?? 1));
  params.set("page_size", String(filters.page_size ?? 20));

  const response = await apiClient.get(`/api/products/products/?${params.toString()}`);
  return response.data;
};

// ============================================================
// My Printers
// ============================================================
export const getPrinters = async (): Promise<MyPrinter[]> => {
  const response = await apiClient.get<PrintersResponse>("/api/company/my-printers/");
  return response.data.results;
};
