import { useEffect, useState } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { FlaskConical, Loader2, LogIn, ShieldCheck } from "lucide-react";
import { useTestMode } from "@/hooks/useTestMode";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/hooks/useAuth";
import { supabase } from "@/integrations/supabase/client";

/** Administrative switch for the standalone Test Mode engine. */
export default function TestModeCard() {
  const { testMode, note, updatedAt, loading, setTestMode } = useTestMode();
  const { user, loading: authLoading, signIn, signOut } = useAuth();
  const { toast } = useToast();
  const [draftNote, setDraftNote] = useState(note ?? "");
  const [busy, setBusy] = useState(false);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [authError, setAuthError] = useState("");
  const [isAdmin, setIsAdmin] = useState(false);
  const [roleLoading, setRoleLoading] = useState(false);

  useEffect(() => { setDraftNote(note ?? ""); }, [note]);

  useEffect(() => {
    let active = true;
    if (!user) {
      setIsAdmin(false);
      setRoleLoading(false);
      return;
    }

    setRoleLoading(true);
    setAuthError("");
    void supabase
      .from("user_roles")
      .select("user_id")
      .eq("user_id", user.id)
      .eq("role", "admin")
      .maybeSingle()
      .then(({ data, error }) => {
        if (!active) return;
        setIsAdmin(!!data && !error);
        if (error) setAuthError("Administrator permission could not be verified. Please retry.");
        setRoleLoading(false);
      });

    return () => { active = false; };
  }, [user]);

  const handleSignIn = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setAuthError("");
    const { error } = await signIn(email, password);
    if (error) setAuthError(error.message || "Sign-in failed. Check your email and password.");
    setPassword("");
    setBusy(false);
  };

  const toggle = async (value: boolean) => {
    if (!user || !isAdmin) return;
    setBusy(true);
    try {
      await setTestMode(value, draftNote || undefined);
      toast({
        title: value ? "Test Mode enabled" : "Test Mode disabled",
        description: value
          ? "All features unlocked platform-wide. Subscription checks are bypassed."
          : "Subscriptions and payments are now enforced.",
      });
    } catch (e: any) {
      toast({ title: "Could not update Test Mode", description: e?.message, variant: "destructive" });
    } finally {
      setBusy(false);
    }
  };

  const saveNote = async () => {
    if (!testMode || !isAdmin) return;
    setBusy(true);
    try {
      await setTestMode(true, draftNote || undefined);
      toast({ title: "Tester message updated" });
    } catch (e: any) {
      toast({ title: "Update failed", description: e?.message, variant: "destructive" });
    } finally {
      setBusy(false);
    }
  };

  const controlsLocked = loading || busy || authLoading || roleLoading || !user || !isAdmin;

  return (
    <Card className={testMode ? "border-warning" : ""}>
      <CardHeader>
        <CardTitle className="text-base flex items-center gap-2">
          <FlaskConical className="h-4 w-4 text-primary" /> Test Mode
          {testMode && <Badge className="ml-2">ACTIVE</Badge>}
        </CardTitle>
        <CardDescription>
          The admin page remains open. Administrator sign-in is required only to change this platform-wide setting.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex items-center justify-between gap-4">
          <div>
            <Label htmlFor="test-mode-switch" className="text-sm font-medium">Enable Test Mode</Label>
            <p className="text-xs text-muted-foreground mt-1 max-w-md">
              When ON, every feature check passes instantly and no subscription is required.
              When OFF, normal tier permissions and payments are enforced.
            </p>
          </div>
          <Switch id="test-mode-switch" checked={testMode} disabled={controlsLocked} onCheckedChange={toggle} />
        </div>

        {!authLoading && !user && (
          <form onSubmit={handleSignIn} className="rounded-lg border bg-muted/30 p-4 space-y-3">
            <div className="flex items-center gap-2 text-sm font-medium">
              <ShieldCheck className="h-4 w-4 text-primary" /> Administrator sign-in
            </div>
            <p className="text-xs text-muted-foreground">
              This protects paid features from being unlocked by a visitor. No admin-page access check has been added.
            </p>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="test-mode-email" className="text-xs">Email</Label>
                <Input
                  id="test-mode-email"
                  type="email"
                  autoComplete="username"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  required
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="test-mode-password" className="text-xs">Password</Label>
                <Input
                  id="test-mode-password"
                  type="password"
                  autoComplete="current-password"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  required
                />
              </div>
            </div>
            {authError && <p role="alert" className="text-xs text-destructive">{authError}</p>}
            <Button type="submit" size="sm" disabled={busy}>
              {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <LogIn className="mr-2 h-4 w-4" />}
              Sign in to control Test Mode
            </Button>
          </form>
        )}

        {user && !roleLoading && !isAdmin && (
          <div role="alert" className="rounded-lg border border-warning bg-warning/10 p-3 space-y-2">
            <p className="text-xs">This account does not have administrator rights, so it cannot change Test Mode.</p>
            <Button type="button" variant="outline" size="sm" onClick={() => void signOut()}>
              Use another account
            </Button>
          </div>
        )}

        {authError && user && <p role="alert" className="text-xs text-destructive">{authError}</p>}

        {testMode && isAdmin && (
          <div className="pt-4 border-t border-dashed space-y-2">
            <Label className="text-xs">Message shown to testers</Label>
            <Input
              value={draftNote}
              placeholder="Safety and demo overrides engaged…"
              onChange={(event) => setDraftNote(event.target.value)}
              onBlur={saveNote}
              maxLength={300}
            />
            {updatedAt && (
              <p className="text-[10px] text-muted-foreground">
                Last changed {new Date(updatedAt).toLocaleString()}
              </p>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
