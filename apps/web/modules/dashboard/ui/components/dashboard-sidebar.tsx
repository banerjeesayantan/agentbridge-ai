"use client";

import { OrganizationSwitcher, useOrganization } from "@clerk/nextjs";
import {
  CreditCardIcon,
  FlaskConicalIcon,
  MessageSquareTextIcon,
  InboxIcon,
  LayoutDashboardIcon,
  LibraryBigIcon,
  Mic,
  PaletteIcon,
} from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
  useSidebar,
} from "@workspace/ui/components/sidebar";
import { cn } from "@workspace/ui/lib/utils";

const customerSupportItems = [
  {
    title: "Conversations",
    url: "/conversations",
    icon: InboxIcon,
  },
  {
    title: "Feedback",
    url: "/feedback",
    icon: MessageSquareTextIcon,
  },
  {
    title: "Knowledge Base",
    url: "/files",
    icon: LibraryBigIcon,
  },
];

const configurationItems = [
  {
    title: "Playground",
    url: "/",
    icon: FlaskConicalIcon,
  },
  {
    title: "Widget Customization",
    url: "/customization",
    icon: PaletteIcon,
  },
  {
    title: "Integrations",
    url: "/integrations",
    icon: LayoutDashboardIcon,
  },
  {
    title: "Voice Assistant",
    url: "/plugins/vapi",
    icon: Mic,
  },
];

const accountItems = [
  {
    title: "Plans & Billing",
    url: "/billing",
    icon: CreditCardIcon,
  },
];

const navigationGroups = [
  {
    title: "Customer Support",
    items: customerSupportItems,
  },
  {
    title: "Configuration",
    items: configurationItems,
  },
  {
    title: "Account",
    items: accountItems,
  },
];

const OrganizationFooter = ({ pathname }: { pathname: string }) => {
  const { state } = useSidebar();
  const { membership } = useOrganization();
  const isCollapsed = state === "collapsed";
  const roleLabel = membership?.role === "org:admin"
    ? "Admin"
    : membership?.role?.replace(/^org:/, "");

  return (
    <div
      className={cn(
        "relative z-50 w-full min-w-0 px-1",
        isCollapsed && "flex justify-center px-0"
      )}
    >
      <OrganizationSwitcher
        afterCreateOrganizationUrl="/"
        afterLeaveOrganizationUrl="/"
        afterSelectOrganizationUrl={pathname}
        appearance={{
          elements: {
            rootBox: cn(
              "relative z-50 min-w-0 pointer-events-auto",
              isCollapsed ? "w-10" : "w-full"
            ),
            organizationSwitcherTrigger: cn(
              "relative z-50 inline-flex min-w-0 cursor-pointer items-center rounded-lg text-left hover:bg-sidebar-accent",
              isCollapsed
                ? "size-10 justify-center p-0"
                : "w-full justify-start px-2 py-3"
            ),
            organizationSwitcherTriggerText: isCollapsed ? "hidden" : "min-w-0",
            organizationPreviewTextContainer: isCollapsed ? "hidden" : "min-w-0",
            organizationSwitcherTriggerIcon: isCollapsed ? "hidden" : "",
            organizationPreviewAvatarBox: "shrink-0",
          },
        }}
      />
      {!isCollapsed && roleLabel && (
        <div className="px-2 pt-1 text-xs text-muted-foreground">
          {roleLabel}
        </div>
      )}
    </div>
  );
};

export const DashboardSidebar = () => {
  const pathname = usePathname();

  const isActive = (url: string) => {
    if (url === "/") {
      return pathname === "/";
    }

    return pathname === url || pathname.startsWith(`${url}/`);
  };

  return (
    <Sidebar className="top-16 h-[calc(100svh-4rem)]" collapsible="icon">
      <SidebarHeader className="min-h-3 p-0" />

      <SidebarContent className="flex-1 overflow-y-auto overflow-x-hidden pt-1">
        {navigationGroups.map((group) => (
          <SidebarGroup key={group.title} className="py-1">
            <SidebarGroupLabel>{group.title}</SidebarGroupLabel>

            <SidebarGroupContent>
              <SidebarMenu>
                {group.items.map((item) => {
                  const active = isActive(item.url);
                  const Icon = item.icon;

                  return (
                    <SidebarMenuItem key={item.title}>
                      <SidebarMenuButton
                        asChild
                        isActive={active}
                        tooltip={item.title}
                        className={cn(
                          active &&
                            "bg-gradient-to-b from-sidebar-primary to-[#0b63f3]! text-sidebar-primary-foreground! hover:to-[#0b63f3]/90!"
                        )}
                      >
                        <Link href={item.url}>
                          <Icon className="size-4" />
                          <span>{item.title}</span>
                        </Link>
                      </SidebarMenuButton>
                    </SidebarMenuItem>
                  );
                })}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        ))}
      </SidebarContent>

      <SidebarFooter className="mt-auto shrink-0 border-t border-sidebar-border px-2 py-3">
        <OrganizationFooter pathname={pathname} />
      </SidebarFooter>

      <SidebarRail />
    </Sidebar>
  );
};
