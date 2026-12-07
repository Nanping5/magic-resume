import { useState } from "react";
import { LogOut, User } from "lucide-react";
import { toast } from "sonner";
import {
  IconResumes,
  IconTemplates,
  IconSettings,
  IconAI,
} from "@/components/shared/icons/SidebarIcons";
import { usePathname, useRouter } from "@/lib/navigation";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarTrigger,
} from "@/components/ui/sidebar";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { Button } from "@/components/ui/button";
import Logo from "@/components/shared/Logo";
import { useLocale, useTranslations } from "@/i18n/compat/client";
import { useAuthStore } from "@/store/useAuthStore";

interface MenuItem {
  title: string;
  url?: string;
  href?: string;
  icon: typeof IconResumes;
  badge?: string;
  items?: { title: string; href: string }[];
}

const DashboardLayout = ({ children }: { children: React.ReactNode }) => {
  const t = useTranslations("dashboard");
  const authT = useTranslations("auth");
  const locale = useLocale();
  const user = useAuthStore((state) => state.user);
  const logout = useAuthStore((state) => state.logout);

  const sidebarItems: MenuItem[] = [
    {
      title: t("sidebar.resumes"),
      url: "/app/dashboard/resumes",
      icon: IconResumes,
    },
    {
      title: t("sidebar.templates"),
      url: "/app/dashboard/templates",
      icon: IconTemplates,
    },
    {
      title: t("sidebar.ai"),
      url: "/app/dashboard/ai",
      icon: IconAI,
    },
    {
      title: t("sidebar.settings"),
      url: "/app/dashboard/settings",
      icon: IconSettings,
    },
  ];

  const router = useRouter();
  const pathname = usePathname();
  const [open, setOpen] = useState(true);
  const [collapsible] = useState<"offcanvas" | "icon" | "none">("icon");

  const handleItemClick = (item: MenuItem) => {
    if (!item.items) {
      router.push(item.url || item.href || "/");
    }
  };

  const isItemActive = (item: MenuItem) => {
    if (item.items) {
      return item.items.some((subItem) => pathname === subItem.href);
    }
    return item.url === pathname || item.href === pathname;
  };

  const handleLogout = async () => {
    await logout();
    toast.success(authT("logoutSuccess"));
    router.replace(`/${locale}`);
  };

  return (
    <div className="flex h-dvh overflow-hidden bg-background">
      <SidebarProvider className="min-h-0" open={open} onOpenChange={setOpen}>
        <Sidebar
          collapsible={collapsible}
          className="border-r border-border/40 bg-card/50 backdrop-blur-xl"
        >
          <SidebarHeader className="h-16 flex items-center justify-center border-b border-border/40">
            <div
              className="w-full cursor-pointer justify-center flex items-center gap-2"
              onClick={() => router.push(`/${locale}`)}
            >
              <Logo
                className="hover:opacity-80 transition-opacity"
                size={36}
              />
              {open && (
                <span className="font-bold text-lg tracking-tight">
                  {t("sidebar.appName")}
                </span>
              )}
            </div>
          </SidebarHeader>
          <SidebarContent className="px-3 py-4">
            <SidebarGroup>
              <SidebarGroupContent>
                <SidebarMenu className="space-y-1">
                  {sidebarItems.map((item) => {
                    const active = isItemActive(item);
                    return (
                      <TooltipProvider delayDuration={0} key={item.title}>
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <SidebarMenuItem key={item.title}>
                              <SidebarMenuButton
                                asChild
                                isActive={active}
                                className={`w-full transition-colors duration-200 h-12 mb-1 [&>svg]:size-5 ${
                                  active
                                    ? "bg-primary/10 text-primary font-medium hover:bg-primary/20 hover:text-primary"
                                    : "text-muted-foreground hover:bg-accent hover:text-accent-foreground"
                                }`}
                              >
                                <div
                                  className="flex items-center gap-3 px-2 cursor-pointer w-full"
                                  onClick={() => handleItemClick(item)}
                                >
                                  <item.icon />
                                  {open && (
                                    <span className="flex-1 text-sm truncate">
                                      {item.title}
                                    </span>
                                  )}
                                </div>
                              </SidebarMenuButton>
                            </SidebarMenuItem>
                          </TooltipTrigger>
                          {!open && (
                            <TooltipContent side="right" className="font-medium">
                              {item.title}
                            </TooltipContent>
                          )}
                        </Tooltip>
                      </TooltipProvider>
                    );
                  })}
                </SidebarMenu>
              </SidebarGroupContent>
            </SidebarGroup>
          </SidebarContent>
          <SidebarFooter className="border-t border-border/40 p-3">
            {user && (
              <div className="flex flex-col gap-2">
                {open ? (
                  <div className="flex items-center justify-between gap-2 rounded-lg bg-muted/50 px-2.5 py-2">
                    <div className="flex min-w-0 items-center gap-2.5">
                      <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-primary/10 text-xs font-semibold text-primary uppercase">
                        {user.username.slice(0, 1)}
                      </div>
                      <div className="min-w-0">
                        <p className="truncate text-sm font-medium text-foreground">
                          {user.username}
                        </p>
                        <p className="truncate text-[11px] text-muted-foreground">
                          {t("sidebar.account")}
                        </p>
                      </div>
                    </div>
                    <TooltipProvider delayDuration={0}>
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            onClick={handleLogout}
                            className="h-8 w-8 shrink-0 text-muted-foreground hover:text-destructive cursor-pointer"
                            aria-label={t("sidebar.logout")}
                          >
                            <LogOut className="h-4 w-4" />
                          </Button>
                        </TooltipTrigger>
                        <TooltipContent side="right">
                          {t("sidebar.logout")}
                        </TooltipContent>
                      </Tooltip>
                    </TooltipProvider>
                  </div>
                ) : (
                  <TooltipProvider delayDuration={0}>
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          onClick={handleLogout}
                          className="mx-auto h-9 w-9 text-muted-foreground hover:text-destructive cursor-pointer"
                          aria-label={t("sidebar.logout")}
                        >
                          <User className="h-4 w-4" />
                        </Button>
                      </TooltipTrigger>
                      <TooltipContent side="right">
                        {user.username} · {t("sidebar.logout")}
                      </TooltipContent>
                    </Tooltip>
                  </TooltipProvider>
                )}
              </div>
            )}
          </SidebarFooter>
        </Sidebar>
        <main className="flex min-h-0 min-w-0 flex-1 flex-col">
          <div className="shrink-0 p-2">
            <SidebarTrigger />
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
        </main>
      </SidebarProvider>
    </div>
  );
};

export default DashboardLayout;
