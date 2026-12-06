import { useEffect, useState } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { FlaskConical } from "lucide-react";
import { useTestMode } from "@/hooks/useTestMode";
import { useToast } from "@/hooks/use-toast";

/** Switch for the standalone Test Mode engine, usable from the open admin dashboard. */
export default function TestModeCard() {
  const { testMode, note, updatedAt, loading, setTestMode } = useTestMode();
  const { toast } = useToast();
  const [draftNote, setDraftNote] = useState(note ?? "");
  const [busy, setBusy] = useState(false);

  useEffect(() => { setDraftNote(note ?? ""); }, [note]);

  const toggle = async (value: boolean) => {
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
    if (!testMode || draftNote === (note ?? "")) return;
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

  return (
    <Card className={testMode ? "border-warning" : ""}>
      <CardHeader>
        <CardTitle className="text-base flex items-center gap-2">
          <FlaskConical className="h-4 w-4 text-primary" /> Test Mode
          {testMode && <Badge className="ml-2">ACTIVE</Badge>}
        </CardTitle>
        <CardDescription>Platform-wide switch. Changes apply to every user instantly.</CardDescription>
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
          <Switch id="test-mode-switch" checked={testMode} disabled={loading || busy} onCheckedChange={toggle} />
        </div>

        {testMode && (
          <div className="pt-4 border-t border-dashed space-y-2">
            <Label className="text-xs">Message shown to testers</Label>
            <Input
              value={draftNote}
              placeholder="Safety and demo overrides engaged…"
              onChange={(event) => setDraftNote(event.target.value)}
              onBlur={saveNote}
              maxLength={300}
            />
          </div>
        )}
        {updatedAt && (
          <p className="text-[10px] text-muted-foreground">Last changed {new Date(updatedAt).toLocaleString()}</p>
        )}
      </CardContent>
    </Card>
  );
}
