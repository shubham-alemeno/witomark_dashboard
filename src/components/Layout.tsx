import { Outlet, useLocation } from "react-router-dom";
import { Separator } from "@/components/ui/separator";
import { SidebarInset, SidebarProvider, SidebarTrigger } from "@/components/ui/sidebar";
import AppSidebar from "@/components/AppSidebar";
import { useDocumentTitle } from "@/hooks/use-document-title";

// Page title mapping
const pageTitles: Record<string, string> = {
  "/": "Dashboard",
  "/dashboard": "Dashboard",
  "/my-qr-fingerprints": "My QR Fingerprints",
  "/my-sqr-fingerprints": "My SQR Fingerprints",
  "/my-wqr-fingerprints": "My WQR Fingerprints",
  "/my-products": "My Products",
  "/my-printers": "My Printers"
};

const Layout = () => {
  const location = useLocation();

  const pageTitle = pageTitles[location.pathname] || "Dashboard";

  // Set document title
  useDocumentTitle(pageTitle);

  return (
    <div className="flex min-h-screen bg-gray-100 dark:bg-gray-900">
      <SidebarProvider>
        <AppSidebar />
        <SidebarInset className="bg-gray-100">
          <header className="flex h-16 shrink-0 items-center gap-2 border-b bg-background px-4">
            <SidebarTrigger className="-ml-1" />
            <Separator orientation="vertical" className="mx-2 h-4" />
            <div className="text-xl font-semibold">{pageTitle}</div>
          </header>
          <div className="flex-1 overflow-auto">
            <Outlet />
          </div>
        </SidebarInset>
      </SidebarProvider>
    </div>
  );
};

export default Layout;
