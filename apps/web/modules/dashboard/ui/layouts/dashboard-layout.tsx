import { DesktopOnlyGate } from "@/modules/dashboard/ui/components/desktop-only-gate";
import { AuthGuard } from "@/modules/auth/ui/components/auth-guard";
import { OrganizationGuard } from "@/modules/auth/ui/components/organization-guard";
import { DashboardSidebar } from "@/modules/dashboard/ui/components/dashboard-sidebar";
import { DashboardBillingBanner } from "@/modules/dashboard/ui/components/dashboard-billing-banner";
import { DashboardTopbar } from "@/modules/dashboard/ui/components/dashboard-topbar";
import { SidebarProvider } from "@workspace/ui/components/sidebar";
import { Provider } from "jotai";
import { cookies } from "next/headers";

export const DashboardLayout = async ({
  children,
}: {
  children: React.ReactNode;
}) => {
  const cookieStore = await cookies();

  // Restore the sidebar state from the cookie.
  const defaultOpen = cookieStore.get("sidebar_state")?.value === "true";

  return (
    <DesktopOnlyGate>
      <AuthGuard>
      <OrganizationGuard>
        <Provider>
          <SidebarProvider defaultOpen={defaultOpen}>
            <div className="flex h-svh min-h-0 w-full min-w-0 flex-col overflow-hidden">
              {/* Shared top bar */}
              <DashboardTopbar />

              {/* Sidebar and page content */}
              <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
                <DashboardSidebar />

                <main className="flex min-h-0 min-w-0 flex-1 basis-0 flex-col overflow-x-hidden overflow-y-auto">
                  <DashboardBillingBanner />
                  <div className="min-h-0 min-w-0 flex-1">{children}</div>
                </main>
              </div>
            </div>
          </SidebarProvider>
        </Provider>
      </OrganizationGuard>
      </AuthGuard>
    </DesktopOnlyGate>
  );
};