import { useMemo, useState, useEffect, useRef } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { Sprout, AlertTriangle, Package, Camera, Sparkles, Trash2, Search, Loader2, CloudOff, RefreshCw, MapPin } from "lucide-react";
import { toast } from "sonner";
import { useNavigate } from "react-router-dom";
import { useAuth } from "@/hooks/useAuth";
import { usePostHarvest, computeRisk, uploadHarvestPhoto, type HarvestEntry, type RiskLevel } from "@/hooks/usePostHarvest";
import { queueHarvest, getPendingCount, syncPendingHarvests, installOfflineSync } from "@/lib/offlineQueue";
import { ProduceSafety } from "@/components/produce-safety/ProduceSafety";
import { OpenInSatelliteButton } from "@/components/satellite/OpenInSatelliteButton";
import { createGeoFeature } from "@/services/satellite/geospatial";
import { PostHarvestStationPanel } from "@/components/PostHarvestStationPanel";
import { createHarvestIdempotencyKey } from "@/lib/harvestIdempotency";
import { validateHarvestEntry } from "@/lib/postHarvestValidation";

const CROP_SUGGESTIONS = ["Maize", "Rice", "Cassava", "Yam", "Tomato", "Pepper", "Onion", "Cocoa", "Plantain", "Beans", "Groundnut", "Millet"];
const UNITS = ["kg", "bags", "tons", "crates", "baskets"];
const STORAGE_METHODS = ["Bagged", "Crib", "Open space", "Sealed container", "Cold storage", "Silo"];
const createSubmissionKey = createHarvestIdempotencyKey;

function riskBadge(level: RiskLevel) {
  if (level === "danger") return <Badge className="bg-red-500 hover:bg-red-500/90 text-white">High Risk</Badge>;
  if (level === "warning") return <Badge className="bg-yellow-500 hover:bg-yellow-500/90 text-black">Warning</Badge>;
  return <Badge className="bg-green-600 hover:bg-green-600/90 text-white">No age-based warning</Badge>;
}

function OverviewPanel({ entries }: { entries: HarvestEntry[] }) {
  const totalQty = entries.reduce((sum, e) => sum + Number(e.quantity || 0), 0);
  const highRisk = entries.filter((e) => computeRisk(e).level === "danger").length;
  const recent = entries.slice(0, 3);
  return (
    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
      <Card><CardContent className="pt-4">
        <div className="flex items-center gap-2 text-muted-foreground text-xs"><Package className="h-4 w-4" /> Total stored</div>
        <p className="text-2xl font-bold mt-1">{entries.length}</p>
        <p className="text-xs text-muted-foreground">{totalQty.toLocaleString()} units total</p>
      </CardContent></Card>
      <Card><CardContent className="pt-4">
        <div className="flex items-center gap-2 text-muted-foreground text-xs"><AlertTriangle className="h-4 w-4 text-red-500" /> High-risk items</div>
        <p className="text-2xl font-bold mt-1 text-red-500">{highRisk}</p>
        <p className="text-xs text-muted-foreground">Need attention now</p>
      </CardContent></Card>
      <Card><CardContent className="pt-4">
        <div className="flex items-center gap-2 text-muted-foreground text-xs"><Sprout className="h-4 w-4" /> Recent harvests</div>
        <p className="text-2xl font-bold mt-1">{recent.length}</p>
        <p className="text-xs text-muted-foreground truncate">{recent.map((r) => r.crop_name).join(", ") || "None"}</p>
      </CardContent></Card>
    </div>
  );
}

function HarvestForm({ onAdded }: { onAdded: () => void }) {
  const { user } = useAuth();
  const { addEntry } = usePostHarvest();
  const [cropName, setCropName] = useState("");
  const [quantity, setQuantity] = useState("");
  const [unit, setUnit] = useState("kg");
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10));
  const [location, setLocation] = useState("");
  const [method, setMethod] = useState("Bagged");
  const [notes, setNotes] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [saving, setSaving] = useState(false);
  const submissionKeyRef = useRef(createSubmissionKey());

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const parsedQuantity = Number(quantity);
    const validationError = validateHarvestEntry({ crop_name: cropName, quantity: parsedQuantity, unit, harvest_date: date });
    if (validationError) { toast.error(validationError); return; }
    if (!user) { toast.error("Please sign in"); return; }
    setSaving(true);
    const idempotencyKey = submissionKeyRef.current;
    const harvestInput = {
      user_id: user.id,
      crop_name: cropName,
      quantity: parsedQuantity,
      unit,
      harvest_date: date,
      storage_location: location || null,
      storage_method: method || null,
      notes: notes || null,
    };
    try {
      if (!navigator.onLine) {
        await queueHarvest(harvestInput, files, idempotencyKey);
        toast.success("Saved offline — will sync automatically when online");
      } else {
        const photoUrls: string[] = [];
        let photoUploadFailed = false;
        for (let index = 0; index < files.length; index++) {
          try {
            photoUrls.push(await uploadHarvestPhoto(user.id, files[index], idempotencyKey, index));
          } catch {
            photoUploadFailed = true;
          }
        }

        if (photoUploadFailed) {
          // Queue the entire record with the same key. Successful uploads are
          // overwritten at the same deterministic paths during retry.
          await queueHarvest(harvestInput, files, idempotencyKey);
          toast.success("Harvest queued for reliable retry because one or more photos could not upload.");
        } else {
          try {
            await addEntry({
              crop_name: cropName,
              quantity: parsedQuantity,
              unit,
              harvest_date: date,
              storage_location: location || null,
              storage_method: method || null,
              notes: notes || null,
              photos: photoUrls,
              client_idempotency_key: idempotencyKey,
            });
            toast.success("Harvest saved");
          } catch {
            // The insert may have succeeded even if its response was lost.
            // Reusing the same key makes the queued retry safe.
            await queueHarvest(harvestInput, files, idempotencyKey);
            toast.success("Saved for automatic retry — duplicate records are prevented.");
          }
        }
      }
      setCropName(""); setQuantity(""); setLocation(""); setNotes(""); setFiles([]);
      submissionKeyRef.current = createSubmissionKey();
      onAdded();
    } catch (err: any) {
      toast.error(err.message || "Could not save");
    } finally { setSaving(false); }
  };

  return (
    <Card>
      <CardHeader><CardTitle className="text-base">Log a new harvest</CardTitle></CardHeader>
      <CardContent>
        <form onSubmit={submit} className="space-y-3">
          <div>
            <Label>Crop name</Label>
            <Input list="crop-suggestions" value={cropName} onChange={(e) => setCropName(e.target.value)} placeholder="e.g. Maize" required />
            <datalist id="crop-suggestions">
              {CROP_SUGGESTIONS.map((c) => <option key={c} value={c} />)}
            </datalist>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label>Quantity</Label>
              <Input type="number" min="0" step="any" value={quantity} onChange={(e) => setQuantity(e.target.value)} required />
            </div>
            <div>
              <Label>Unit</Label>
              <Select value={unit} onValueChange={setUnit}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>{UNITS.map((u) => <SelectItem key={u} value={u}>{u}</SelectItem>)}</SelectContent>
              </Select>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label>Harvest date</Label>
              <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} max={new Date().toISOString().slice(0, 10)} />
            </div>
            <div>
              <Label>Storage method</Label>
              <Select value={method} onValueChange={setMethod}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>{STORAGE_METHODS.map((m) => <SelectItem key={m} value={m}>{m}</SelectItem>)}</SelectContent>
              </Select>
            </div>
          </div>
          <div>
            <Label>Storage location</Label>
            <Input value={location} onChange={(e) => setLocation(e.target.value)} placeholder="Warehouse, room, farm…" />
          </div>
          <div>
            <Label>Notes (optional)</Label>
            <Textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
          </div>
          <div>
            <Label className="flex items-center gap-2"><Camera className="h-4 w-4" /> Add photos</Label>
            <Input type="file" accept="image/*" capture="environment" multiple onChange={(e) => setFiles(Array.from(e.target.files || []))} />
            {files.length > 0 && (
              <div className="flex gap-2 mt-2 flex-wrap">
                {files.map((f, i) => (
                  <img key={i} src={URL.createObjectURL(f)} alt="preview" className="h-14 w-14 object-cover rounded border" />
                ))}
              </div>
            )}
          </div>
          <Button type="submit" className="w-full h-11" disabled={saving}>
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : "Save Harvest"}
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}

function HarvestList({ entries, onAdvice, onDelete, onCaptureLocation, capturingEntryId }: { entries: HarvestEntry[]; onAdvice: (e: HarvestEntry) => void; onDelete: (id: string) => void; onCaptureLocation: (entry: HarvestEntry) => void; capturingEntryId: string | null }) {
  const [search, setSearch] = useState("");
  const [riskFilter, setRiskFilter] = useState<RiskLevel | "all">("all");

  const filtered = useMemo(() => {
    return entries.filter((e) => {
      if (search && !e.crop_name.toLowerCase().includes(search.toLowerCase())) return false;
      if (riskFilter !== "all" && computeRisk(e).level !== riskFilter) return false;
      return true;
    });
  }, [entries, search, riskFilter]);

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-base">Stored harvests</CardTitle><p className="text-xs text-muted-foreground">Risk labels are age-based estimates, not live temperature/humidity readings or confirmation that produce is safe.</p>
        <div className="flex gap-2 mt-2">
          <div className="relative flex-1">
            <Search className="absolute left-2 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
            <Input className="pl-8" placeholder="Search crop…" value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>
          <Select value={riskFilter} onValueChange={(v) => setRiskFilter(v as any)}>
            <SelectTrigger className="w-32"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All risks</SelectItem>
              <SelectItem value="safe">No age-based warning</SelectItem>
              <SelectItem value="warning">Warning</SelectItem>
              <SelectItem value="danger">High Risk</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </CardHeader>
      <CardContent>
        {filtered.length === 0 ? (
          <p className="text-sm text-muted-foreground text-center py-6">No harvest entries yet. Log your first harvest to start tracking.</p>
        ) : (
          <div className="space-y-3">
            {filtered.map((e) => {
              const risk = computeRisk(e);
              return (
                <div key={e.id} className="border rounded-lg p-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-semibold">{e.crop_name}</span>
                        <span className="text-sm text-muted-foreground">{Number(e.quantity).toLocaleString()} {e.unit}</span>
                        {riskBadge(risk.level)}
                      </div>
                      <p className="text-xs text-muted-foreground mt-1">
                        {risk.days} day{risk.days === 1 ? "" : "s"} since harvest · {e.storage_method || "N/A"} · {e.storage_location || "no location"}
                      </p>
                      <p className="text-xs mt-1">{risk.message}</p>
                      {risk.storageObservation && (
                        <p className="text-xs mt-1 text-muted-foreground">
                          Storage sensor: {risk.storageObservation.temperature_c.toFixed(1)}°C · {risk.storageObservation.humidity_pct.toFixed(1)}% RH · {risk.storageObservationFresh ? "recent reading" : "stale reading"} ({new Date(risk.storageObservation.observed_at).toLocaleString()})
                        </p>
                      )}
                      {e.photos && e.photos.length > 0 && (
                        <div className="flex gap-2 mt-2 flex-wrap">
                          {e.photos.map((url, i) => (
                            <a key={i} href={url} target="_blank" rel="noreferrer">
                              <img src={url} alt="" className="h-14 w-14 object-cover rounded border" />
                            </a>
                          ))}
                        </div>
                      )}
                    </div>
                    <div className="flex flex-col gap-1 shrink-0">
                      {e.storage_location?.trim() && (
                        <Button size="sm" variant="outline" onClick={() => onCaptureLocation(e)} disabled={capturingEntryId === e.id}>
                          {capturingEntryId === e.id ? <Loader2 className="h-3 w-3 mr-1 animate-spin" /> : <MapPin className="h-3 w-3 mr-1" />}
                          Capture GPS
                        </Button>
                      )}
                      <Button size="sm" variant="outline" onClick={() => onAdvice(e)}>
                        <Sparkles className="h-3 w-3 mr-1" /> Advice
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => onDelete(e.id)} className="text-red-500">
                        <Trash2 className="h-3 w-3" />
                      </Button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function AdviceModal({ entry, open, onClose }: { entry: HarvestEntry | null; open: boolean; onClose: () => void }) {
  if (!entry) return null;
  const risk = computeRisk(entry);
  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent>
        <DialogHeader><DialogTitle>Post-Harvest Spoilage Guidance</DialogTitle></DialogHeader>
        <div className="space-y-3 text-sm">
          <p><b>Crop:</b> {entry.crop_name}</p>
          <p><b>Days stored:</b> {risk.days}</p>
          <p><b>Storage method:</b> {entry.storage_method || "N/A"}</p>
          <p><b>Risk level:</b> {riskBadge(risk.level)}</p>
          {risk.storageObservation && <p><b>Latest linked storage sensor:</b> {risk.storageObservation.temperature_c.toFixed(1)}°C and {risk.storageObservation.humidity_pct.toFixed(1)}% RH, observed {new Date(risk.storageObservation.observed_at).toLocaleString()} ({risk.storageObservationFresh ? "recent" : "stale"}).</p>}
          <div className="p-3 bg-muted rounded-md text-xs leading-relaxed">
            <strong>Rule-based storage estimate (not sensor-verified):</strong> {risk.message} This estimate uses elapsed time and recorded storage method only. It does not measure storage conditions or establish food safety. Inspect produce and measure actual conditions before making safety decisions.
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Close</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export default function PostHarvestTracker() {
  const { user } = useAuth();
  const { entries, loading, deleteEntry, fetchEntries } = usePostHarvest();
  const [adviceEntry, setAdviceEntry] = useState<HarvestEntry | null>(null);
  const [pending, setPending] = useState(() => getPendingCount(user?.id));
  const [online, setOnline] = useState(typeof navigator === "undefined" ? true : navigator.onLine);
  const [syncing, setSyncing] = useState(false);
  const [capturingEntryId, setCapturingEntryId] = useState<string | null>(null);

  useEffect(() => {
    installOfflineSync();
    const refresh = () => setPending(getPendingCount(user?.id));
    const onOnline = () => { setOnline(true); refresh(); };
    const onOffline = () => setOnline(false);
    window.addEventListener("agc:queue-changed", refresh);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    const t = setInterval(refresh, 5000);
    return () => {
      window.removeEventListener("agc:queue-changed", refresh);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      clearInterval(t);
    };
  }, [user?.id]);

  const dangerCount = entries.filter((e) => computeRisk(e).level === "danger").length;
  const latestMappedStorage = entries.find((entry) => entry.storage_location?.trim())?.storage_location;

  const handleDelete = async (id: string) => {
    if (!confirm("Delete this harvest entry?")) return;
    try {
      await deleteEntry(id);
      toast.success("Entry deleted");
    } catch (error) {
      toast.error("Could not delete harvest entry", {
        description: error instanceof Error ? error.message : "Please retry.",
      });
    }
  };

  const captureStorageLocation = async (entry: HarvestEntry) => {
    if (!entry.storage_location?.trim()) return;
    if (!navigator.geolocation) {
      toast.error("This device/browser does not provide GPS location.");
      return;
    }

    setCapturingEntryId(entry.id);
    try {
      const position = await new Promise<GeolocationPosition>((resolve, reject) => {
        navigator.geolocation.getCurrentPosition(resolve, reject, {
          enableHighAccuracy: true,
          maximumAge: 5000,
          timeout: 20000,
        });
      });
      const accuracyM = position.coords.accuracy;
      const ageMs = Date.now() - position.timestamp;
      if (!Number.isFinite(accuracyM) || accuracyM < 0.1 || accuracyM > 100) {
        throw new Error("GPS accuracy must be 100 m or better. Move to an area with a clearer GPS signal and try again.");
      }
      if (!Number.isFinite(position.timestamp) || ageMs > 30000 || ageMs < -15000) {
        throw new Error("The device returned an old GPS fix. Try again to capture a current position.");
      }

      await createGeoFeature({
        featureType: "other",
        name: entry.storage_location.trim(),
        description: "User-captured device GPS position for a post-harvest storage location. The GPS fix identifies the device position; the facility identity and boundary are not independently verified.",
        visibility: "private",
        geometry: {
          type: "Point",
          coordinates: [position.coords.longitude, position.coords.latitude],
        },
        properties: {
          category: "post_harvest_storage",
          post_harvest_entry_id: entry.id,
          crop_name: entry.crop_name,
          storage_method: entry.storage_method,
          gps_accuracy_m: accuracyM,
          captured_at: new Date(position.timestamp).toISOString(),
        },
        sourceName: "Browser device GPS · user opt-in",
        acquisitionDate: new Date(position.timestamp).toISOString(),
        dataQuality: "observed",
      });
      toast.success("Storage GPS point saved to the shared Satellite map", {
        description: "Device accuracy ±" + Math.round(accuracyM) + " m. Facility identity remains user-provided.",
      });
    } catch (error) {
      toast.error("Could not capture storage location", {
        description: error instanceof Error ? error.message : "Device GPS or map storage failed.",
      });
    } finally {
      setCapturingEntryId(null);
    }
  };

  const runSync = async () => {
    setSyncing(true);
    const r = await syncPendingHarvests();
    setSyncing(false);
    setPending(getPendingCount(user?.id));
    if (r.synced) { toast.success(`Synced ${r.synced} entr${r.synced === 1 ? "y" : "ies"}`); fetchEntries(); }
    if (r.failed) toast.error(`${r.failed} still pending — will retry`);
    if (!r.synced && !r.failed) toast.message("Nothing to sync");
  };

  return (
    <div className="p-4 lg:p-8 max-w-6xl mx-auto space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold flex items-center gap-2"><Sprout className="h-6 w-6 text-primary" /> Post-Harvest Tracker</h1>
          <p className="text-sm text-muted-foreground">Track stored crops, monitor spoilage risk and map storage points using opt-in device GPS.</p>
        </div>
        {latestMappedStorage && <OpenInSatelliteButton query={latestMappedStorage} label="Search the storage location name (may be approximate)" zoom={16}>Find storage name</OpenInSatelliteButton>}
      </div>

      {(pending > 0 || !online) && (
        <div className="bg-yellow-500/10 border border-yellow-500/30 text-yellow-800 dark:text-yellow-200 rounded-lg p-3 flex items-center justify-between gap-2 text-sm">
          <div className="flex items-center gap-2">
            <CloudOff className="h-4 w-4" />
            <span>
              {!online ? "You're offline. " : ""}
              {pending > 0 ? `${pending} entr${pending === 1 ? "y" : "ies"} waiting to sync.` : "All saved locally — will sync when online."}
            </span>
          </div>
          {online && pending > 0 && (
            <Button size="sm" variant="outline" onClick={runSync} disabled={syncing}>
              {syncing ? <Loader2 className="h-3 w-3 animate-spin" /> : <RefreshCw className="h-3 w-3 mr-1" />} Sync now
            </Button>
          )}
        </div>
      )}

      {dangerCount > 0 && (
        <div className="bg-red-500/10 border border-red-500/30 text-red-700 dark:text-red-300 rounded-lg p-3 flex items-start gap-2 text-sm">
          <AlertTriangle className="h-5 w-5 shrink-0" />
          <div><b>{dangerCount}</b> harvest{dangerCount > 1 ? "s are" : " is"} at high spoilage risk. Inspect storage now.</div>
        </div>
      )}

      <OverviewPanel entries={entries} />

      <Tabs defaultValue="log" className="w-full">
        <TabsList className="grid grid-cols-2 sm:grid-cols-4 w-full">
          <TabsTrigger value="log">Log harvest</TabsTrigger>
          <TabsTrigger value="list">Stored ({entries.length})</TabsTrigger>
          <TabsTrigger value="produce-safety">Produce &amp; Safety</TabsTrigger>
          <TabsTrigger value="station">Post-Harvest Station</TabsTrigger>
        </TabsList>
        <TabsContent value="log" className="mt-3">
          <HarvestForm onAdded={() => { /* realtime refresh */ }} />
        </TabsContent>
        <TabsContent value="list" className="mt-3">
          {loading ? (
            <div className="text-center py-6 text-muted-foreground"><Loader2 className="h-5 w-5 animate-spin inline" /></div>
          ) : (
            <HarvestList entries={entries} onAdvice={(e) => setAdviceEntry(e)} onDelete={handleDelete} onCaptureLocation={(entry) => void captureStorageLocation(entry)} capturingEntryId={capturingEntryId} />
          )}
        </TabsContent>
        <TabsContent value="produce-safety" className="mt-3">
          <ProduceSafety />
        </TabsContent>
        <TabsContent value="station" className="mt-3">
          <PostHarvestStationPanel entries={entries.map((entry) => ({ id: entry.id, crop_name: entry.crop_name }))} />
        </TabsContent>
      </Tabs>

      <AdviceModal entry={adviceEntry} open={!!adviceEntry} onClose={() => setAdviceEntry(null)} />
    </div>
  );
}
