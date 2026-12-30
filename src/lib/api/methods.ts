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

export const getScans = async (filters: DashboardFilters = {}): Promise<Paginated<Scan>> => {
  const params = new URLSearchParams();
  buildDurationParams(params, filters);
  params.set("type", filters.type ?? "qr");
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
// up to MAX_LOCATION_PAGES, so a range with thousands of scans still shows them all.
const LOCATION_PAGE_SIZE = 500;
const MAX_LOCATION_PAGES = 20; // 10,000 scans
const LOCATION_PAGE_CONCURRENCY = 4;

export const getScanLocations = async (filters: DashboardFilters = {}): Promise<ScanLocationsResponse> => {
  // Same duration params as stats/scan-data, so the map matches the stat cards' range
  const params = new URLSearchParams();
  buildDurationParams(params, filters);
  // The path says "qr" for backward compatibility; `type` picks the marker family
  params.set("type", filters.type ?? "qr");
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

  const pages: ScanLocation[][] = [first.results];
  const remaining = Array.from({ length: Math.max(0, totalPages - 1) }, (_, i) => i + 2);
  for (let i = 0; i < remaining.length; i += LOCATION_PAGE_CONCURRENCY) {
    const batch = await Promise.all(remaining.slice(i, i + LOCATION_PAGE_CONCURRENCY).map(fetchPage));
    pages.push(...batch.map((b) => b.results));
  }

  // count stays the backend's total, so the Dashboard can say when the cap cut scans off
  return { ...first, results: pages.flat() };
};

// ============================================================
// My Witomarks
// ============================================================
export const getWitomarks = async (filters: ListFilters = {}): Promise<Paginated<Witomark>> => {
  const params = new URLSearchParams();
  const type = filters.type ?? "qr";
  // "qr" is the endpoint's default, so the QR request stays as it always was
  if (type !== "qr") params.set("type", type);
  if (filters.search) params.set("search", filters.search);
  if (filters.status && filters.status !== "All") params.set("status", filters.status);
  params.set("page", String(filters.page ?? 1));
  params.set("page_size", String(filters.page_size ?? 20));

  const response = await apiClient.get(`/api/fingerprints/witomarks/?${params.toString()}`);
  // A backend that doesn't know `type` ignores it and returns QR codes. Never list those as SQR/WQR.
  if (type !== "qr" && response.data.results.some((w: Witomark) => w.type?.toLowerCase() !== type)) {
    throw new Error(`witomarks endpoint ignored type=${type}`);
  }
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
