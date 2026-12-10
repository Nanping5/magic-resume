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
  useSidebar,
} from "@/components/ui/sidebar";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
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

interface DashboardShellProps {
  children: React.ReactNode;
  sidebarItems: MenuItem[];
  collapsible: "offcanvas" | "icon" | "none";
  locale: string;
  user: { username: string } | null;
  isItemActive: (item: MenuItem) => boolean;
  onNavigate: (url: string) => void;
  onLogout: () => Promise<void>;
  t: ReturnType<typeof useTranslations>;
}

const DashboardShell = ({
  children,
  sidebarItems,
  collapsible,
  locale,
  user,
  isItemActive,
  onNavigate,
  onLogout,
  t,
}: DashboardShellProps) => {
  const { open, isMobile, setOpenMobile } = useSidebar();
  const showExpanded = open || isMobile;
  const activeItem = sidebarItems.find(isItemActive);

  const handleItemClick = (item: MenuItem) => {
    if (!item.items) {
      if (isMobile) setOpenMobile(false);
      onNavigate(item.url || item.href || "/");
    }
  };

  const handleLogoClick = () => {
    if (isMobile) setOpenMobile(false);
    onNavigate(`/${locale}`);
  };

  const handleLogoutClick = async () => {
    if (isMobile) setOpenMobile(false);
    await onLogout();
  };

  return (
    <>
      <Sidebar
        collapsible={collapsible}
        className="border-r border-border/40 bg-card/50 backdrop-blur-xl"
      >
        <SidebarHeader className="h-16 flex items-center justify-center border-b border-border/40">
          <button
            type="button"
            className="w-full cursor-pointer justify-center flex items-center gap-2 bg-transparent border-0"
            onClick={handleLogoClick}
          >
            <Logo
              className="hover:opacity-80 transition-opacity"
              size={36}
            />
            {showExpanded && (
              <span className="font-bold text-lg tracking-tight">
                {t("sidebar.appName")}
              </span>
            )}
          </button>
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
                              <button
                                type="button"
                                className="flex items-center gap-3 px-2 cursor-pointer w-full text-left"
                                onClick={() => handleItemClick(item)}
                              >
                                <item.icon />
                                {showExpanded && (
                                  <span className="flex-1 text-sm truncate">
                                    {item.title}
                                  </span>
                                )}
                              </button>
                            </SidebarMenuButton>
                          </SidebarMenuItem>
                        </TooltipTrigger>
                        {!showExpanded && (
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
        <SidebarFooter className="border-t border-border/40 p-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))]">
          {user && (
            <div className="flex flex-col gap-2">
              {showExpanded ? (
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
                          onClick={handleLogoutClick}
                          className="h-9 w-9 sm:h-8 sm:w-8 shrink-0 text-muted-foreground hover:text-destructive cursor-pointer"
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
                <Popover>
                  <TooltipProvider delayDuration={0}>
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <PopoverTrigger asChild>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className="mx-auto h-9 w-9 text-muted-foreground hover:text-foreground cursor-pointer"
                            aria-label={`${user.username} · ${t("sidebar.account")}`}
                          >
                            <User className="h-4 w-4" />
                          </Button>
                        </PopoverTrigger>
                      </TooltipTrigger>
                      <TooltipContent side="right">
                        {user.username}
                      </TooltipContent>
                    </Tooltip>
                  </TooltipProvider>
                  <PopoverContent side="right" align="end" className="w-52 p-2.5 space-y-2">
                    <div className="px-1.5 py-1">
                      <p className="truncate text-sm font-medium text-foreground">
                        {user.username}
                      </p>
                      <p className="truncate text-xs text-muted-foreground">
                        {t("sidebar.account")}
                      </p>
                    </div>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={handleLogoutClick}
                      className="w-full justify-start gap-2 text-muted-foreground hover:text-destructive cursor-pointer"
                    >
                      <LogOut className="h-4 w-4" />
                      <span>{t("sidebar.logout")}</span>
                    </Button>
                  </PopoverContent>
                </Popover>
              )}
            </div>
          )}
        </SidebarFooter>
      </Sidebar>
      <main className="flex min-h-0 min-w-0 flex-1 flex-col">
        {isMobile ? (
          <header className="shrink-0 flex h-12 [@media(min-height:500px)]:h-14 items-center justify-between gap-2 border-b border-border/50 bg-background/95 px-3 backdrop-blur-md">
            <div className="flex min-w-0 items-center gap-2">
              <SidebarTrigger className="h-9 w-9 shrink-0" />
              <button
                type="button"
                className="flex min-w-0 items-center gap-2 cursor-pointer bg-transparent border-0 p-0"
                onClick={() => onNavigate(`/${locale}`)}
              >
                <Logo size={26} />
                <span className="truncate text-sm font-semibold text-foreground">
                  {activeItem?.title || t("sidebar.appName")}
                </span>
              </button>
            </div>
          </header>
        ) : (
          <div className="shrink-0 p-2">
            <SidebarTrigger />
          </div>
        )}
        <div
          data-dashboard-scroll-container
          className="min-h-0 flex-1 overflow-y-auto"
        >
          {children}
        </div>
      </main>
    </>
  );
};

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

  const isItemActive = (item: MenuItem) => {
    if (item.items) {
      return item.items.some((subItem) => pathname === subItem.href);
    }
    return item.url === pathname || item.href === pathname;
  };

  const handleLogout = async () => {
    await logout({ keepLoggingOut: true });
    toast.success(authT("logoutSuccess"));
    try {
      await router.replace(`/${locale}`);
    } finally {
      useAuthStore.getState().clearLoggingOut();
    }
  };

  return (
    <div className="flex h-dvh overflow-hidden bg-background">
      <SidebarProvider className="min-h-0" open={open} onOpenChange={setOpen}>
        <DashboardShell
          sidebarItems={sidebarItems}
          collapsible={collapsible}
          locale={locale}
          user={user}
          isItemActive={isItemActive}
          onNavigate={(url) => router.push(url)}
          onLogout={handleLogout}
          t={t}
        >
          {children}
        </DashboardShell>
      </SidebarProvider>
    </div>
  );
};

export default DashboardLayout;
