import React, { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Search } from "lucide-react";
import { DateRangePicker } from "@/components/ui/date-picker";
import { format } from "date-fns";
import WorldMap from "@/components/WorldMap";
import TablePagination from "@/components/TablePagination";
import { cn } from "@/lib/utils";
import { getDashboardStats, getScans, getScanLocations } from "@/lib/api/methods";
import { DashboardStats, Scan, ScanLocation, ScanType } from "@/lib/api/types";

const PAGE_SIZE = 20;

const SCAN_TYPES: { value: ScanType; label: string }[] = [
  { value: "qr", label: "QR" },
  { value: "sqr", label: "SQR" },
  { value: "wqr", label: "WQR" }
];

const durationLabels: Record<string, string> = {
  "7days": "last 7 days",
  "30days": "last 30 days",
  "90days": "last 90 days"
};

// Pull "lat,lng" out of a Google Maps URL like https://www.google.com/maps?q=18.6,77.8
const parseLatLng = (url: string | null): { lat: number; lng: number } | null => {
  if (!url) return null;
  const match = url.match(/[?&]q=(-?\d+\.?\d*),\s*(-?\d+\.?\d*)/);
  if (!match) return null;
  return { lat: parseFloat(match[1]), lng: parseFloat(match[2]) };
};

// Short reason for a failed API call: the backend's `{"error": "..."}` text when it
// sends one (400s), otherwise the HTTP status or network error.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const describeApiError = (e: any): string => {
  const status = e?.response?.status;
  const backendMsg = e?.response?.data?.error ?? e?.response?.data?.detail;
  if (backendMsg) return `${backendMsg}${status ? ` (HTTP ${status})` : ""}`;
  if (status) return `HTTP ${status}`;
  return e?.message ?? "unknown error";
};

const Dashboard = () => {
  const [searchParams, setSearchParams] = useSearchParams();
  const [viewType, setViewType] = useState("list");

  // Filters
  const [searchTerm, setSearchTerm] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [sortBy, setSortBy] = useState("latest");
  const [resultFilter, setResultFilter] = useState("all");
  const [scanTypes, setScanTypes] = useState<ScanType[]>(SCAN_TYPES.map((t) => t.value));
  const [durationFilter, setDurationFilter] = useState("30days");
  const [customStartDate, setCustomStartDate] = useState<Date | undefined>();
  const [customEndDate, setCustomEndDate] = useState<Date | undefined>();

  // Data
  const [stats, setStats] = useState<DashboardStats | null>(null);
  const [scans, setScans] = useState<Scan[]>([]);
  const [scanLocations, setScanLocations] = useState<ScanLocation[]>([]);
  // Total scans the locations endpoint says exist (it returns at most 500)
  const [scanLocationsTotal, setScanLocationsTotal] = useState(0);
  const [scanLocationsError, setScanLocationsError] = useState<string | null>(null);
  const [scanLocationsLoading, setScanLocationsLoading] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Pagination
  const [currentPage, setCurrentPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [totalCount, setTotalCount] = useState(0);

  const getDurationLabel = () => {
    if (durationFilter === "custom" && customStartDate && customEndDate) {
      return `${format(customStartDate, "MMM d, yyyy")} - ${format(customEndDate, "MMM d, yyyy")}`;
    }
    if (durationFilter === "custom") return "custom range";
    return durationLabels[durationFilter] || "last 30 days";
  };

  const customRangeIncomplete = durationFilter === "custom" && (!customStartDate || !customEndDate);

  const scanTypesLabel = scanTypes.map((t) => t.toUpperCase()).join(" / ");

  // WQR scans carry a signature name instead of a product name
  const hasWqr = scanTypes.includes("wqr");
  const nameLabel = !hasWqr ? "Product" : scanTypes.length === 1 ? "Signature" : "Product / Signature";

  // Rebuilt from SCAN_TYPES so the order never depends on click order
  const toggleScanType = (type: ScanType) =>
    setScanTypes((prev) => {
      const next = SCAN_TYPES.map((t) => t.value).filter((v) => (v === type ? !prev.includes(v) : prev.includes(v)));
      return next.length ? next : prev;
    });

  // Map markers for the selected scan types
  const locationDataForMap = useMemo(() => {
    // Custom range with a date still missing: show nothing rather than every scan
    if (customRangeIncomplete) return [];
    // The locations endpoint applies the date range itself (in IST), so no client-side filter
    return scanLocations
      .map((loc, index) => ({
        id: index + 1,
        type: loc.type,
        lat: loc.latitude,
        lng: loc.longitude,
        status: loc.result,
        location: loc.reference_id,
        scannedAt: loc.scanned_at,
        maps_url: loc.maps_url
      }));
  }, [scanLocations, customRangeIncomplete]);

  // Sync view type from URL
  useEffect(() => {
    const view = searchParams.get("view");
    if (view === "list" || view === "map") {
      setViewType(view);
    }
  }, [searchParams]);

  // Fetch dashboard data.
  // When filters change (not page), always resets to page 1 to avoid a
  // double-fetch: we derive the effective page inside the effect rather
  // than from a separate reset useEffect.
  const filterKey = `${scanTypes}|${durationFilter}|${resultFilter}|${searchQuery}|${sortBy}|${customStartDate}|${customEndDate}`;
  const prevFilterKeyRef = React.useRef(filterKey);
  const locationsRequestRef = React.useRef(0);
  const dataRequestRef = React.useRef(0);

  const locationsKey = `${scanTypes}|${durationFilter}|${customStartDate}|${customEndDate}`;
  const rangeFilters = {
    duration: durationFilter,
    startDate: customStartDate ? format(customStartDate, "yyyy-MM-dd") : undefined,
    endDate: customEndDate ? format(customEndDate, "yyyy-MM-dd") : undefined
  };

  useEffect(() => {
    const filtersChanged = prevFilterKeyRef.current !== filterKey;
    prevFilterKeyRef.current = filterKey;

    // When filters change, snap back to page 1 (skip the redundant fetch
    // that would happen if we let a separate reset-effect change currentPage).
    const page = filtersChanged ? 1 : currentPage;
    if (filtersChanged && currentPage !== 1) {
      setCurrentPage(1);
      return; // the setCurrentPage will trigger this effect again with page=1
    }

    // Custom range picked but only one end chosen yet — keep showing the current data
    if (customRangeIncomplete) return;

    // Ignore responses from an older filter selection that resolve late
    const requestId = ++dataRequestRef.current;
    const isStale = () => requestId !== dataRequestRef.current;

    const fetchData = async () => {
      try {
        setLoading(true);
        setError(null);

        const filters = {
          ...rangeFilters,
          types: scanTypes,
          search: searchQuery || undefined,
          sort: sortBy,
          result: resultFilter
        };

        // Stats + scans fail together
        const [statsResponse, scansResponse] = await Promise.all([
          getDashboardStats(filters),
          getScans({ ...filters, page, page_size: PAGE_SIZE })
        ]);
        if (isStale()) return;

        setStats(statsResponse);
        setScans(scansResponse.results);
        setTotalCount(scansResponse.count);
        setTotalPages(scansResponse.total_pages);
      } catch (err) {
        if (isStale()) return;
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const e = err as any;
        const status = e?.response?.status;
        console.error("Error fetching dashboard data:", {
          url: e?.config?.url,
          status,
          response: e?.response?.data,
          message: e?.message
        });
        // Clear the old numbers so they can't pass as the newly selected range
        setStats(null);
        setScans([]);
        setError(`Failed to load dashboard data for the selected range: ${describeApiError(e)}`);
      } finally {
        if (!isStale()) setLoading(false);
      }
    };

    fetchData();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filterKey, currentPage]);

  // Map locations depend only on the scan types and date range, and load independently of the
  // stats/table so a failure in one doesn't leave the other showing an old range.
  useEffect(() => {
    if (customRangeIncomplete) return;
    const requestId = ++locationsRequestRef.current;
    setScanLocationsError(null);
    setScanLocationsLoading(true);
    getScanLocations({ ...rangeFilters, types: scanTypes })
      .then((res) => {
        if (requestId !== locationsRequestRef.current) return;
        setScanLocations(res.results);
        setScanLocationsTotal(res.count ?? res.results.length);
      })
      .catch((err) => {
        if (requestId !== locationsRequestRef.current) return;
        console.error("Failed to load map locations:", err);
        setScanLocations([]);
        setScanLocationsTotal(0);
        setScanLocationsError(describeApiError(err));
      })
      .finally(() => {
        if (requestId === locationsRequestRef.current) setScanLocationsLoading(false);
      });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [locationsKey]);

  const handleSearch = () => setSearchQuery(searchTerm);

  const handleViewChange = (view: string) => {
    setViewType(view);
    setSearchParams({ view });
  };

  return (
    <div className="space-y-6 p-6 bg-gray-50 min-h-screen">
      {/* Stats Cards with Controls */}
      <div className="flex items-start justify-between gap-6">
        <div className="grid grid-cols-1 md:grid-cols-3 gap-6 flex-1">
          <Card className="bg-[#ffebc7]">
            <CardContent className="p-4">
              <p className="text-sm text-gray-600 mb-1">Total scans (all types) in</p>
              <p className="text-sm text-gray-600 mb-2">{getDurationLabel()}</p>
              <div className="flex items-center gap-2">
                <img src="/total-scans.png" className="w-6 h-6 flex-shrink-0" />
                <span className="text-3xl font-bold text-gray-900">
                  {loading ? "..." : error || customRangeIncomplete ? "—" : stats?.total_scans?.toLocaleString() || "0"}
                </span>
              </div>
            </CardContent>
          </Card>

          <Card className="bg-[#c6f4ee]">
            <CardContent className="p-4">
              <p className="text-sm text-gray-600 mb-1">Genuine scans (all types) in</p>
              <p className="text-sm text-gray-600 mb-2">{getDurationLabel()}</p>
              <div className="flex items-center gap-2">
                <img src="/result-genuine.png" className="w-6 h-6 flex-shrink-0" />
                <span className="text-3xl font-bold text-gray-900">
                  {loading ? "..." : error || customRangeIncomplete ? "—" : stats?.genuine_scans?.toLocaleString() || "0"}
                </span>
              </div>
            </CardContent>
          </Card>

          <Card className="bg-[#ffe1e1]">
            <CardContent className="p-4">
              <p className="text-sm text-gray-600 mb-1">Tampered scans (all types) in</p>
              <p className="text-sm text-gray-600 mb-2">{getDurationLabel()}</p>
              <div className="flex items-center gap-2">
                <img src="/result-counterfeit.png" className="w-6 h-6 flex-shrink-0" />
                <span className="text-3xl font-bold text-gray-900">
                  {loading ? "..." : error || customRangeIncomplete ? "—" : stats?.tampered_scans?.toLocaleString() || "0"}
                </span>
              </div>
            </CardContent>
          </Card>
        </div>

        {/* Controls */}
        <div className="flex flex-col gap-4 min-w-fit">
          <div className="flex flex-col gap-2">
            <div className="flex items-center gap-2">
              <span className="text-sm text-gray-600">Duration:</span>
              <Select value={durationFilter} onValueChange={setDurationFilter}>
                <SelectTrigger className="w-40">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="7days">Last 7 days</SelectItem>
                  <SelectItem value="30days">Last 30 days</SelectItem>
                  <SelectItem value="90days">Last 90 days</SelectItem>
                  <SelectItem value="custom">Custom Range</SelectItem>
                </SelectContent>
              </Select>
            </div>
            {durationFilter === "custom" && (
              <DateRangePicker
                startDate={customStartDate}
                endDate={customEndDate}
                onStartDateChange={setCustomStartDate}
                onEndDateChange={setCustomEndDate}
                className="flex-shrink-0"
              />
            )}
          </div>
          <div className="flex w-fit mx-auto bg-white rounded-lg border-none shadow-sm">
            <Button
              variant={viewType === "list" ? "default" : "ghost"}
              size="sm"
              onClick={() => handleViewChange("list")}
              className="rounded-r-none">
              List view
            </Button>
            <Button
              variant={viewType === "map" ? "default" : "ghost"}
              size="sm"
              onClick={() => handleViewChange("map")}
              className="rounded-l-none">
              Map view
            </Button>
          </div>
        </div>
      </div>

      {/* Scan type filter: applies to both the list and the map */}
      <div
        role="group"
        aria-label="Scan types"
        className="flex flex-wrap items-center gap-3 bg-white rounded-lg shadow-sm px-5 py-3">
        <span className="text-sm font-semibold text-gray-900 mr-1">Show scans from:</span>
        {SCAN_TYPES.map((t) => {
          const checked = scanTypes.includes(t.value);
          const isLast = checked && scanTypes.length === 1;
          return (
            <label
              key={t.value}
              title={isLast ? "At least one type must stay selected" : undefined}
              className={cn(
                "flex items-center gap-2 rounded-md border-2 px-4 py-1.5 text-sm font-semibold select-none transition-colors focus-within:ring-2 focus-within:ring-[#02bc5f]/40",
                checked
                  ? "border-[#02bc5f] bg-[#e9faf1] text-gray-900"
                  : "border-gray-200 bg-white text-gray-500 hover:border-gray-300",
                isLast ? "cursor-not-allowed" : "cursor-pointer"
              )}>
              <input
                type="checkbox"
                checked={checked}
                disabled={isLast}
                onChange={() => toggleScanType(t.value)}
                className="h-4 w-4 accent-[#02bc5f]"
              />
              {t.label}
            </label>
          );
        })}
        <span className="text-sm text-gray-500">Select one or more</span>
      </div>

      {viewType === "map" ? (
        <div className="bg-white rounded-lg shadow-sm border-none">
          {error && <div className="px-4 py-2 text-sm text-red-600 border-b border-gray-100">{error}</div>}
          {scanLocationsError && (
            <div className="px-4 py-2 text-sm text-red-600 border-b border-gray-100">
              Failed to load scan locations for the selected range: {scanLocationsError}
            </div>
          )}
          {!customRangeIncomplete && scanLocationsTotal > scanLocations.length && (
            <div className="px-4 py-2 text-sm text-amber-700 bg-amber-50 border-b border-amber-100 rounded-t-lg">
              The map is showing the {scanLocations.length.toLocaleString()} scans returned out of{" "}
              {scanLocationsTotal.toLocaleString()} in total. Narrow the date range to see the rest.
            </div>
          )}
          <div className="h-96 relative" id="map-container">
            <WorldMap locationData={locationDataForMap} />
            {!customRangeIncomplete && scanLocationsLoading && (
              <div className="absolute top-3 left-1/2 -translate-x-1/2 z-10 bg-white shadow-md rounded-full px-4 py-1.5 text-sm text-gray-700 pointer-events-none">
                Loading scans…
              </div>
            )}
            {!customRangeIncomplete && !scanLocationsLoading && !scanLocationsError && scanLocations.length === 0 && (
              <div className="absolute top-3 left-1/2 -translate-x-1/2 z-10 bg-white shadow-md rounded-full px-4 py-1.5 text-sm text-gray-700 pointer-events-none">
                No {scanTypesLabel} scans with a location in this period
              </div>
            )}
            {customRangeIncomplete && (
              <div className="absolute inset-0 z-10 flex items-center justify-center bg-white/60 rounded-md pointer-events-none">
                <div className="bg-white shadow-md rounded-lg px-4 py-3 text-sm text-gray-700">
                  Pick a start and end date to see scans on the map
                </div>
              </div>
            )}
          </div>
        </div>
      ) : (
        <Card className="bg-white">
          <CardHeader className="pb-4">
            <div className="flex items-center justify-between">
              <div className="flex gap-6">
                <CardTitle className="text-lg font-semibold">Scan data</CardTitle>
                <div className="relative flex-1">
                  <div className="w-[300px]">
                    <Input
                      placeholder={`Search ${nameLabel.toLowerCase()} by name`}
                      value={searchTerm}
                      onChange={(e) => setSearchTerm(e.target.value)}
                      onKeyDown={(e) => e.key === "Enter" && handleSearch()}
                      className="w-full pr-10 h-8"
                    />
                  </div>
                  <button
                    onClick={handleSearch}
                    className="absolute right-0 top-0 h-8 w-10 flex rounded-r-md justify-center items-center bg-gray-300">
                    <Search className="h-4 w-4 text-muted-foreground" />
                  </button>
                </div>
              </div>
              <div className="flex gap-4">
                <Select value={sortBy} onValueChange={setSortBy}>
                  <SelectTrigger className="w-48 h-8">
                    <SelectValue placeholder="Sort by: Latest first" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="latest">Sort by: Latest first</SelectItem>
                    <SelectItem value="oldest">Sort by: Oldest first</SelectItem>
                  </SelectContent>
                </Select>

                <Select value={resultFilter} onValueChange={setResultFilter}>
                  <SelectTrigger className="w-32 h-8">
                    <SelectValue placeholder="Status: All" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">Status: All</SelectItem>
                    <SelectItem value="genuine">Status: Genuine</SelectItem>
                    <SelectItem value="counterfeit">Status: Counterfeit</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
          </CardHeader>

          <CardContent>
            <Table>
              <TableHeader>
                <TableRow className="border-none bg-gray-100">
                  <TableHead className="text-left font-medium text-gray-900">Result</TableHead>
                  <TableHead className="text-left font-medium text-gray-900">Type</TableHead>
                  <TableHead className="text-left font-medium text-gray-900">Scan ID</TableHead>
                  <TableHead className="text-left font-medium text-gray-900">{nameLabel} Name</TableHead>
                  <TableHead className="text-left font-medium text-gray-900">Scan time</TableHead>
                  <TableHead className="text-left font-medium text-gray-900">Location</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {loading ? (
                  <TableRow>
                    <TableCell colSpan={6} className="text-center py-8">
                      Loading scan data...
                    </TableCell>
                  </TableRow>
                ) : error ? (
                  <TableRow>
                    <TableCell colSpan={6} className="text-center py-8 text-red-600">
                      {error}
                    </TableCell>
                  </TableRow>
                ) : scans.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={6} className="text-center py-8 text-gray-500">
                      No scan data found
                    </TableCell>
                  </TableRow>
                ) : (
                  scans.map((scan) => {
                    const coords = parseLatLng(scan.location);
                    return (
                      <TableRow key={`${scan.type}-${scan.scan_id}`} className="border-b border-gray-200 hover:bg-gray-50">
                        <TableCell>
                          {scan.result === "genuine" || scan.result === "counterfeit" ? (
                            <img
                              src={scan.result === "genuine" ? "/result-genuine.png" : "/result-counterfeit.png"}
                              alt={scan.result}
                              className="w-5 h-5"
                            />
                          ) : (
                            <span className="text-xs text-gray-500 capitalize">{scan.result}</span>
                          )}
                        </TableCell>
                        <TableCell>
                          <span className="rounded bg-gray-100 px-2 py-0.5 text-xs font-semibold text-gray-700">
                            {scan.type?.toUpperCase()}
                          </span>
                        </TableCell>
                        <TableCell className="font-medium">{scan.scan_id}</TableCell>
                        <TableCell>{scan.product_name || "-"}</TableCell>
                        <TableCell className="text-gray-600">{new Date(scan.scan_time).toLocaleString()}</TableCell>
                        <TableCell className="text-gray-600">
                          {coords ? (
                            <a
                              href={scan.location as string}
                              target="_blank"
                              rel="noreferrer"
                              className="text-[#02bc5f] hover:text-[#029951] font-medium hover:underline cursor-pointer">
                              {coords.lat.toFixed(4)}, {coords.lng.toFixed(4)}
                            </a>
                          ) : (
                            "-"
                          )}
                        </TableCell>
                      </TableRow>
                    );
                  })
                )}
              </TableBody>
            </Table>
          </CardContent>

          {!loading && !error && (
            <TablePagination
              currentPage={currentPage}
              totalPages={totalPages}
              totalCount={totalCount}
              pageSize={PAGE_SIZE}
              onPageChange={setCurrentPage}
            />
          )}
        </Card>
      )}
    </div>
  );
};

export default Dashboard;
