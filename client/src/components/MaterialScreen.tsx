import { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
    Button, Checkbox, InlineLoading, InlineNotification, Modal, Search, Select, SelectItem,
    Tab, TabList, TabPanel, TabPanels, Tabs, Table, TableBody, TableCell, TableHead,
    TableHeader, TableRow, Tag, TextArea, TextInput, Tile,
} from '@carbon/react';
import { Add, Checkmark, Close, Edit, SendAlt } from '@carbon/icons-react';
import type { User } from '../types';
import { requestJson, ApiError } from '../api';
import { fetchJson, errorMessage } from '../queries';
import { formatQuantity } from '../level';
import { localToday } from '../invoices/types';
import {
    IDLE_ALERT_DAYS, IDLE_WARN_DAYS, MATERIAL_STATUS_LABEL, idleLevel,
    type MaterialStatus, type SalesMaterial, type SalesOwner,
    type MaterialResponse, type SalesMaterialRequest,
} from '../material/types';

type LightSupplier = { id: number; name: string };

const shortDate = (iso: string) => {
    const d = new Date(iso.length === 10 ? `${iso}T12:00:00` : iso);
    return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString('en-US');
};

function IdleBadge({ days, active }: { days: number; active: boolean }) {
    if (!active) return <span className="muted">—</span>;
    const lvl = idleLevel(days);
    if (lvl === 'alert') return <Tag size="sm" type="red">{days} days idle</Tag>;
    if (lvl === 'warn') return <Tag size="sm" type="warm-gray">{days} days idle</Tag>;
    return <span>{days === 0 ? 'Today' : `${days} d`}</span>;
}

function StatusBadge({ status }: { status: MaterialStatus }) {
    const type = status === 'available' ? 'green'
        : status === 'in_use' ? 'blue'
            : status === 'transferred' ? 'purple' : 'gray';
    return <Tag size="sm" type={type}>{MATERIAL_STATUS_LABEL[status]}</Tag>;
}

export function MaterialScreen({ user }: { user: User }) {
    const queryClient = useQueryClient();
    const [tab, setTab] = useState(0);
    const [search, setSearch] = useState('');
    const [ownerFilter, setOwnerFilter] = useState('all');
    const [statusFilter, setStatusFilter] = useState('active');
    const [idleFilter, setIdleFilter] = useState('all');

    const [createOpen, setCreateOpen] = useState(false);
    const [editing, setEditing] = useState<SalesMaterial | null>(null);
    const [requesting, setRequesting] = useState<SalesMaterial | null>(null);
    const [notice, setNotice] = useState<string | null>(null);
    const [actionError, setActionError] = useState<string | null>(null);
    const [processingReq, setProcessingReq] = useState<number | null>(null);

    const materialQuery = useQuery({
        queryKey: ['material'],
        queryFn: fetchJson<MaterialResponse>('/api/material'),
    });

    const requestsQuery = useQuery({
        queryKey: ['material', 'requests'],
        queryFn: fetchJson<{ requests: SalesMaterialRequest[] }>('/api/material/requests'),
    });

    const suppliersQuery = useQuery({
        queryKey: ['suppliers', 'material-picker'],
        queryFn: fetchJson<{ suppliers: LightSupplier[] }>('/api/suppliers'),
    });

    const materials = useMemo(() => materialQuery.data?.materials ?? [], [materialQuery.data]);
    const owners = useMemo(() => materialQuery.data?.owners ?? [], [materialQuery.data]);
    const summary = materialQuery.data?.summary;
    const requests = useMemo(() => requestsQuery.data?.requests ?? [], [requestsQuery.data]);
    const suppliers = useMemo(() => suppliersQuery.data?.suppliers ?? [], [suppliersQuery.data]);

    const refreshAll = () => {
        void queryClient.invalidateQueries({ queryKey: ['material'] });
    };

    const filtered = useMemo(() => {
        const q = search.trim().toLowerCase();
        return materials.filter(m => {
            if (ownerFilter === 'mine' && m.owner_id !== user.id) return false;
            if (ownerFilter !== 'all' && ownerFilter !== 'mine' && String(m.owner_id) !== ownerFilter) return false;
            if (statusFilter === 'active' && !['available', 'in_use'].includes(m.status)) return false;
            if (statusFilter !== 'all' && statusFilter !== 'active' && m.status !== statusFilter) return false;
            if (idleFilter === '30' && !(m.idle_days >= IDLE_WARN_DAYS && ['available', 'in_use'].includes(m.status))) return false;
            if (idleFilter === '60' && !(m.idle_days >= IDLE_ALERT_DAYS && ['available', 'in_use'].includes(m.status))) return false;
            if (q) {
                const text = [m.description, m.purchase_order, m.work_order, m.supplier, m.owner, m.location, m.notes]
                    .filter(Boolean).join(' ').toLowerCase();
                if (!text.includes(q)) return false;
            }
            return true;
        });
    }, [materials, search, ownerFilter, statusFilter, idleFilter, user.id]);

    const byWorkOrder = useMemo(() => {
        const groups = new Map<string, SalesMaterial[]>();
        for (const m of materials) {
            if (!['available', 'in_use'].includes(m.status)) continue;
            const key = m.work_order?.trim() || 'No work order';
            const list = groups.get(key) ?? [];
            list.push(m);
            groups.set(key, list);
        }
        return [...groups.entries()].sort(([a], [b]) => {
            if (a === 'No work order') return 1;
            if (b === 'No work order') return -1;
            return a.localeCompare(b);
        });
    }, [materials]);

    const shareablePool = useMemo(() =>
        materials
            .filter(m => ['available', 'in_use'].includes(m.status)
                && Number(m.available_quantity) > 0
                && (m.shareable || m.idle_days >= IDLE_WARN_DAYS))
            .sort((a, b) => b.idle_days - a.idle_days),
    [materials]);

    const pendingForMe = useMemo(() =>
        requests.filter(s => s.status === 'pending' && (s.owner_id === user.id || user.role === 'admin')),
    [requests, user.id, user.role]);

    async function respondRequest(id: number, status: 'approved' | 'rejected' | 'cancelled') {
        setProcessingReq(id);
        setActionError(null);
        setNotice(null);
        try {
            await requestJson(`/api/material/requests/${id}`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ status }),
            });
            setNotice(
                status === 'approved' ? 'Transfer approved.'
                    : status === 'rejected' ? 'Request rejected.'
                        : 'Request cancelled.'
            );
            refreshAll();
        } catch (err) {
            setActionError(err instanceof ApiError ? err.message : errorMessage(err));
        } finally {
            setProcessingReq(null);
        }
    }

    const canEditMaterial = (m: SalesMaterial) =>
        user.role === 'admin' || m.owner_id === user.id || m.created_by === user.id;

    return <section className="page stack">
        <div className="page-heading">
            <h1>Material</h1>
            <Button renderIcon={Add} onClick={() => { setActionError(null); setCreateOpen(true); }}>Register material</Button>
        </div>

        {notice && <InlineNotification kind="success" title={notice} onCloseButtonClick={() => setNotice(null)} />}
        {actionError && <InlineNotification kind="error" title="Could not complete action" subtitle={actionError} onCloseButtonClick={() => setActionError(null)} />}
        {materialQuery.error && <InlineNotification kind="error" title="Could not load material" subtitle={errorMessage(materialQuery.error)} hideCloseButton />}

        {summary && <div className="metric-grid">
            <Tile className="panel metric">
                <p className="eyebrow">Active material</p>
                <p className="metric-value">{summary.active}</p>
                <Button kind="ghost" size="sm" onClick={() => { setTab(0); setStatusFilter('active'); setIdleFilter('all'); }}>View active</Button>
            </Tile>
            <Tile className="panel metric">
                <p className="eyebrow">Idle (+{IDLE_WARN_DAYS} days)</p>
                <p className="metric-value">{summary.idle_30}</p>
                <Button kind="ghost" size="sm" onClick={() => { setTab(0); setStatusFilter('active'); setIdleFilter('30'); }}>Filter +{IDLE_WARN_DAYS} d</Button>
            </Tile>
            <Tile className="panel metric">
                <p className="eyebrow">Stalled (+{IDLE_ALERT_DAYS} days)</p>
                <p className="metric-value">{summary.idle_60}</p>
                <Button kind="ghost" size="sm" onClick={() => setTab(2)}>View surplus</Button>
            </Tile>
            <Tile className="panel metric">
                <p className="eyebrow">Requests for me</p>
                <p className="metric-value">{summary.requests_for_me}</p>
                <Button kind="ghost" size="sm" onClick={() => setTab(2)}>Review requests</Button>
            </Tile>
        </div>}

        <Tile className="panel stack">
            <Tabs selectedIndex={tab} onChange={({ selectedIndex }) => setTab(selectedIndex)}>
                <TabList aria-label="Material views">
                    <Tab>Sales inventory</Tab>
                    <Tab>By work order ({byWorkOrder.length})</Tab>
                    <Tab>
                        Surplus & requests
                        {pendingForMe.length > 0 ? ` (${pendingForMe.length})` : ''}
                    </Tab>
                </TabList>
                <TabPanels>
                    <TabPanel>
                        <div className="stack pt-4">
                        <div className="inventory-filters items-end">
                            <Search
                                id="material-search"
                                labelText="Search material"
                                placeholder="Material, PO, WO, supplier, or owner…"
                                value={search}
                                onChange={e => setSearch(e.target.value)}
                            />
                            <Select id="material-owner" labelText="Owner" value={ownerFilter} onChange={e => setOwnerFilter(e.target.value)}>
                                <SelectItem value="all" text="All owners" />
                                <SelectItem value="mine" text="Mine only" />
                                {owners.map(p => <SelectItem key={p.id} value={String(p.id)} text={p.name} />)}
                            </Select>
                            <Select id="material-status" labelText="Status" value={statusFilter} onChange={e => setStatusFilter(e.target.value)}>
                                <SelectItem value="active" text="Available and in use" />
                                <SelectItem value="all" text="All" />
                                <SelectItem value="available" text="Available" />
                                <SelectItem value="in_use" text="In use" />
                                <SelectItem value="depleted" text="Depleted" />
                                <SelectItem value="transferred" text="Transferred" />
                            </Select>
                            <Select id="material-idle" labelText="Idle time" value={idleFilter} onChange={e => setIdleFilter(e.target.value)}>
                                <SelectItem value="all" text="Any age" />
                                <SelectItem value="30" text={`Over ${IDLE_WARN_DAYS} days`} />
                                <SelectItem value="60" text={`Over ${IDLE_ALERT_DAYS} days`} />
                            </Select>
                        </div>

                        {materialQuery.isLoading && <InlineLoading description="Loading material…" />}
                        {!materialQuery.isLoading && filtered.length === 0 && (
                            <p className="muted">No material matches these filters.</p>
                        )}
                        {filtered.length > 0 && <div className="table-scroll">
                            <Table className="card-table">
                                <TableHead>
                                    <TableRow>
                                        {['Material', 'Available', 'Owner', 'PO / Supplier', 'Work order', 'Idle', 'Status', 'Actions'].map(h => (
                                            <TableHeader key={h}>{h}</TableHeader>
                                        ))}
                                    </TableRow>
                                </TableHead>
                                <TableBody>
                                    {filtered.map(m => {
                                        const active = ['available', 'in_use'].includes(m.status) && Number(m.available_quantity) > 0;
                                        return <TableRow key={m.id}>
                                            <TableCell>
                                                <strong>{m.description}</strong>
                                                {m.location && <span className="note-cell muted">Location: {m.location}</span>}
                                                {m.shareable && active && <Tag size="sm" type="teal">Shareable</Tag>}
                                                {m.notes && <span className="note-cell muted">{m.notes}</span>}
                                            </TableCell>
                                            <TableCell data-label="Available" className="mono">
                                                {formatQuantity(Number(m.available_quantity))} / {formatQuantity(Number(m.initial_quantity))} {m.unit}
                                            </TableCell>
                                            <TableCell data-label="Owner">
                                                <strong>{m.owner}</strong>
                                                <span className="note-cell muted">Arrived: {shortDate(m.arrival_date)}</span>
                                            </TableCell>
                                            <TableCell data-label="PO / Supplier">
                                                <span className="mono">{m.purchase_order || 'No PO'}</span>
                                                <span className="note-cell muted">{m.supplier || 'No supplier'}</span>
                                            </TableCell>
                                            <TableCell data-label="Work order" className="mono">
                                                {m.work_order || '—'}
                                            </TableCell>
                                            <TableCell data-label="Idle">
                                                <IdleBadge days={m.idle_days} active={active} />
                                            </TableCell>
                                            <TableCell data-label="Status">
                                                <StatusBadge status={m.status} />
                                            </TableCell>
                                            <TableCell data-label="Actions">
                                                <div className="row">
                                                    {active && m.owner_id !== user.id && (
                                                        <Button size="sm" kind="tertiary" renderIcon={SendAlt} onClick={() => setRequesting(m)}>
                                                            Request
                                                        </Button>
                                                    )}
                                                    {canEditMaterial(m) && (
                                                        <Button size="sm" kind="ghost" renderIcon={Edit} onClick={() => setEditing(m)}>
                                                            Edit
                                                        </Button>
                                                    )}
                                                </div>
                                            </TableCell>
                                        </TableRow>;
                                    })}
                                </TableBody>
                            </Table>
                        </div>}
                        </div>
                    </TabPanel>

                    <TabPanel>
                        <div className="stack pt-4">
                        {byWorkOrder.length === 0 && <p className="muted">No active material on work orders.</p>}
                        {byWorkOrder.map(([wo, items]) => {
                            const reps = [...new Set(items.map(i => i.owner))];
                            const idle = items.filter(i => i.idle_days >= IDLE_WARN_DAYS).length;
                            return <Tile key={wo} className="panel stack border border-border">
                                <div className="row spread">
                                    <div>
                                        <h3 className="mono text-base font-semibold">{wo}</h3>
                                        <p className="muted">
                                            {items.length} {items.length === 1 ? 'item' : 'items'} · Owners: {reps.join(', ')}
                                        </p>
                                    </div>
                                    {idle > 0 && <Tag type="warm-gray">{idle} idle (+{IDLE_WARN_DAYS} d)</Tag>}
                                </div>
                                <div className="table-scroll">
                                    <Table size="sm" className="card-table">
                                        <TableHead>
                                            <TableRow>
                                                {['Material', 'Available', 'Owner', 'PO', 'Supplier', 'Idle', ''].map(h => (
                                                    <TableHeader key={h}>{h}</TableHeader>
                                                ))}
                                            </TableRow>
                                        </TableHead>
                                        <TableBody>
                                            {items.map(m => <TableRow key={m.id}>
                                                <TableCell><strong>{m.description}</strong></TableCell>
                                                <TableCell data-label="Available" className="mono">{formatQuantity(Number(m.available_quantity))} {m.unit}</TableCell>
                                                <TableCell data-label="Owner">{m.owner}</TableCell>
                                                <TableCell data-label="PO" className="mono">{m.purchase_order || '—'}</TableCell>
                                                <TableCell data-label="Supplier">{m.supplier || '—'}</TableCell>
                                                <TableCell data-label="Idle"><IdleBadge days={m.idle_days} active /></TableCell>
                                                <TableCell>
                                                    {m.owner_id !== user.id && Number(m.available_quantity) > 0 && (
                                                        <Button size="sm" kind="ghost" renderIcon={SendAlt} onClick={() => setRequesting(m)}>Request</Button>
                                                    )}
                                                </TableCell>
                                            </TableRow>)}
                                        </TableBody>
                                    </Table>
                                </div>
                            </Tile>;
                        })}
                        </div>
                    </TabPanel>

                    <TabPanel>
                        <div className="stack pt-4">
                        <div className="stack">
                            <h3>Transfer requests</h3>
                            {requestsQuery.isLoading && <InlineLoading description="Loading requests…" />}
                            {!requestsQuery.isLoading && requests.length === 0 && (
                                <p className="muted">No transfer requests yet.</p>
                            )}
                            {requests.length > 0 && <div className="table-scroll">
                                <Table className="card-table">
                                    <TableHead>
                                        <TableRow>
                                            {['Material', 'Quantity', 'From → To', 'Target WO / Message', 'Status', 'Actions'].map(h => (
                                                <TableHeader key={h}>{h}</TableHeader>
                                            ))}
                                        </TableRow>
                                    </TableHead>
                                    <TableBody>
                                        {requests.map(s => {
                                            const canRespond = s.status === 'pending' && (s.owner_id === user.id || user.role === 'admin');
                                            const canCancel = s.status === 'pending' && (s.requester_id === user.id || user.role === 'admin');
                                            const statusType = s.status === 'pending' ? 'warm-gray'
                                                : s.status === 'approved' ? 'green'
                                                    : s.status === 'rejected' ? 'red' : 'gray';
                                            return <TableRow key={s.id}>
                                                <TableCell>
                                                    <strong>{s.material_description}</strong>
                                                    <span className="note-cell muted">
                                                        PO: {s.purchase_order || '—'} · {s.supplier || 'No supplier'}
                                                    </span>
                                                </TableCell>
                                                <TableCell data-label="Quantity" className="mono">
                                                    {formatQuantity(Number(s.requested_quantity))} {s.unit}
                                                </TableCell>
                                                <TableCell data-label="From → To">
                                                    {s.owner} → <strong>{s.requester}</strong>
                                                    <span className="note-cell muted">{shortDate(s.created_at)}</span>
                                                </TableCell>
                                                <TableCell data-label="Target WO / Message">
                                                    {s.target_work_order && <span className="mono">WO: {s.target_work_order}</span>}
                                                    {s.message && <span className="note-cell muted">{s.message}</span>}
                                                    {!s.target_work_order && !s.message && <span className="muted">—</span>}
                                                </TableCell>
                                                <TableCell data-label="Status">
                                                    <Tag size="sm" type={statusType}>{s.status}</Tag>
                                                </TableCell>
                                                <TableCell data-label="Actions">
                                                    <div className="row">
                                                        {canRespond && <>
                                                            <Button size="sm" kind="primary" renderIcon={Checkmark} disabled={processingReq === s.id}
                                                                onClick={() => void respondRequest(s.id, 'approved')}>Approve</Button>
                                                            <Button size="sm" kind="danger--tertiary" renderIcon={Close} disabled={processingReq === s.id}
                                                                onClick={() => void respondRequest(s.id, 'rejected')}>Reject</Button>
                                                        </>}
                                                        {!canRespond && canCancel && (
                                                            <Button size="sm" kind="ghost" disabled={processingReq === s.id}
                                                                onClick={() => void respondRequest(s.id, 'cancelled')}>Cancel</Button>
                                                        )}
                                                    </div>
                                                </TableCell>
                                            </TableRow>;
                                        })}
                                    </TableBody>
                                </Table>
                            </div>}
                        </div>

                        <div className="stack border-t border-border pt-4">
                            <h3>Idle (+{IDLE_WARN_DAYS} days) or shareable</h3>
                            {shareablePool.length === 0 && (
                                <p className="muted">No idle or shareable material.</p>
                            )}
                            {shareablePool.length > 0 && <div className="table-scroll">
                                <Table className="card-table">
                                    <TableHead>
                                        <TableRow>
                                            {['Material', 'Available', 'Owner', 'PO / WO', 'Idle', ''].map(h => (
                                                <TableHeader key={h}>{h}</TableHeader>
                                            ))}
                                        </TableRow>
                                    </TableHead>
                                    <TableBody>
                                        {shareablePool.map(m => <TableRow key={m.id}>
                                            <TableCell>
                                                <strong>{m.description}</strong>
                                                {m.supplier && <span className="note-cell muted">{m.supplier}</span>}
                                            </TableCell>
                                            <TableCell data-label="Available" className="mono">{formatQuantity(Number(m.available_quantity))} {m.unit}</TableCell>
                                            <TableCell data-label="Owner"><strong>{m.owner}</strong></TableCell>
                                            <TableCell data-label="PO / WO" className="mono">{m.purchase_order || '—'} · {m.work_order || '—'}</TableCell>
                                            <TableCell data-label="Idle"><IdleBadge days={m.idle_days} active /></TableCell>
                                            <TableCell>
                                                {m.owner_id !== user.id
                                                    ? <Button size="sm" kind="tertiary" renderIcon={SendAlt} onClick={() => setRequesting(m)}>Request from {m.owner}</Button>
                                                    : <Tag size="sm" type="outline">Yours</Tag>}
                                            </TableCell>
                                        </TableRow>)}
                                    </TableBody>
                                </Table>
                            </div>}
                        </div>
                        </div>
                    </TabPanel>
                </TabPanels>
            </Tabs>
        </Tile>

        {createOpen && <RegisterMaterialModal
            user={user}
            owners={owners}
            suppliers={suppliers}
            onClose={() => setCreateOpen(false)}
            onSaved={() => { setCreateOpen(false); setNotice('Material registered.'); refreshAll(); }}
        />}

        {editing && <EditMaterialModal
            material={editing}
            owners={owners}
            suppliers={suppliers}
            onClose={() => setEditing(null)}
            onSaved={() => { setEditing(null); setNotice('Changes saved.'); refreshAll(); }}
        />}

        {requesting && <RequestMaterialModal
            material={requesting}
            onClose={() => setRequesting(null)}
            onSent={() => { setRequesting(null); setNotice(`Request sent to ${requesting.owner}.`); refreshAll(); }}
        />}
    </section>;
}

function RegisterMaterialModal({ user, owners, suppliers, onClose, onSaved }: {
    user: User;
    owners: SalesOwner[];
    suppliers: LightSupplier[];
    onClose: () => void;
    onSaved: () => void;
}) {
    const [description, setDescription] = useState('');
    const [quantity, setQuantity] = useState('1');
    const [unit, setUnit] = useState('piece');
    const [purchaseOrder, setPurchaseOrder] = useState('');
    const [supplierId, setSupplierId] = useState('');
    const [supplierText, setSupplierText] = useState('');
    const [workOrder, setWorkOrder] = useState('');
    const [location, setLocation] = useState('');
    const [ownerId, setOwnerId] = useState(String(user.id));
    const [arrivalDate, setArrivalDate] = useState(localToday);
    const [shareable, setShareable] = useState(false);
    const [notes, setNotes] = useState('');
    const [error, setError] = useState<string | null>(null);
    const [saving, setSaving] = useState(false);

    async function save() {
        setSaving(true);
        setError(null);
        try {
            await requestJson('/api/material', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    description,
                    initial_quantity: Number(quantity),
                    unit,
                    purchase_order: purchaseOrder || null,
                    supplier_id: supplierId ? Number(supplierId) : null,
                    supplier_text: supplierId ? null : (supplierText || null),
                    work_order: workOrder || null,
                    location: location || null,
                    owner_id: Number(ownerId),
                    arrival_date: arrivalDate || null,
                    shareable,
                    notes: notes || null,
                }),
            });
            onSaved();
        } catch (err) {
            setError(err instanceof ApiError ? err.message : errorMessage(err));
        } finally {
            setSaving(false);
        }
    }

    return <Modal
        open
        modalHeading="Register sales material"
        primaryButtonText={saving ? 'Saving…' : 'Register'}
        secondaryButtonText="Cancel"
        primaryButtonDisabled={saving || !description.trim()}
        onRequestClose={onClose}
        onRequestSubmit={() => void save()}
    >
        <div className="stack">
            {error && <InlineNotification kind="error" title="Could not register" subtitle={error} hideCloseButton />}
            <TextInput id="mat-desc" labelText="Material / Description" placeholder="e.g. Steel plate 1/4 in 4x8 ft" value={description} onChange={e => setDescription(e.target.value)} />
            <div className="form-grid">
                <TextInput id="mat-qty" labelText="Quantity" type="number" step="any" min="0.001" value={quantity} onChange={e => setQuantity(e.target.value)} />
                <TextInput id="mat-unit" labelText="Unit" placeholder="piece, length, kg, m…" value={unit} onChange={e => setUnit(e.target.value)} />
            </div>
            <div className="form-grid">
                <TextInput id="mat-po" labelText="Purchase order (PO)" placeholder="e.g. PO-2026-145" value={purchaseOrder} onChange={e => setPurchaseOrder(e.target.value)} />
                <TextInput id="mat-wo" labelText="Work order (WO)" placeholder="e.g. WO-892" value={workOrder} onChange={e => setWorkOrder(e.target.value)} />
            </div>
            <div className="form-grid">
                <Select id="mat-sup" labelText="Supplier (catalog)" value={supplierId} onChange={e => setSupplierId(e.target.value)}>
                    <SelectItem value="" text="Type another / unlinked" />
                    {suppliers.map(p => <SelectItem key={p.id} value={String(p.id)} text={p.name} />)}
                </Select>
                {!supplierId && <TextInput id="mat-sup-txt" labelText="Supplier name" placeholder="e.g. North Steel" value={supplierText} onChange={e => setSupplierText(e.target.value)} />}
            </div>
            <div className="form-grid">
                <Select id="mat-owner" labelText="Owner (sales)" value={ownerId} onChange={e => setOwnerId(e.target.value)}>
                    {owners.map(p => <SelectItem key={p.id} value={String(p.id)} text={p.name} />)}
                </Select>
                <TextInput id="mat-date" labelText="Arrival date" type="date" value={arrivalDate} onChange={e => setArrivalDate(e.target.value)} />
            </div>
            <TextInput id="mat-loc" labelText="Location (optional)" placeholder="e.g. Rack B / Sales yard" value={location} onChange={e => setLocation(e.target.value)} />
            <Checkbox id="mat-share" labelText="Mark as shareable with teammates" checked={shareable} onChange={(_, { checked }) => setShareable(checked)} />
            <TextArea id="mat-notes" labelText="Notes (optional)" rows={2} value={notes} onChange={e => setNotes(e.target.value)} />
        </div>
    </Modal>;
}

function EditMaterialModal({ material, owners, suppliers, onClose, onSaved }: {
    material: SalesMaterial;
    owners: SalesOwner[];
    suppliers: LightSupplier[];
    onClose: () => void;
    onSaved: () => void;
}) {
    const [availableQty, setAvailableQty] = useState(String(Number(material.available_quantity)));
    const [status, setStatus] = useState<MaterialStatus>(material.status);
    const [purchaseOrder, setPurchaseOrder] = useState(material.purchase_order ?? '');
    const [workOrder, setWorkOrder] = useState(material.work_order ?? '');
    const [supplierId, setSupplierId] = useState(material.supplier_id ? String(material.supplier_id) : '');
    const [supplierText, setSupplierText] = useState(material.supplier_text ?? '');
    const [ownerId, setOwnerId] = useState(String(material.owner_id));
    const [location, setLocation] = useState(material.location ?? '');
    const [shareable, setShareable] = useState(material.shareable);
    const [markUsed, setMarkUsed] = useState(false);
    const [notes, setNotes] = useState(material.notes ?? '');
    const [error, setError] = useState<string | null>(null);
    const [saving, setSaving] = useState(false);

    async function save() {
        setSaving(true);
        setError(null);
        try {
            await requestJson(`/api/material/${material.id}`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    available_quantity: Number(availableQty),
                    status,
                    purchase_order: purchaseOrder || null,
                    work_order: workOrder || null,
                    supplier_id: supplierId ? Number(supplierId) : null,
                    supplier_text: supplierId ? null : (supplierText || null),
                    owner_id: Number(ownerId),
                    location: location || null,
                    shareable,
                    mark_used: markUsed,
                    notes: notes || null,
                }),
            });
            onSaved();
        } catch (err) {
            setError(err instanceof ApiError ? err.message : errorMessage(err));
        } finally {
            setSaving(false);
        }
    }

    return <Modal
        open
        modalHeading={`Update: ${material.description}`}
        primaryButtonText={saving ? 'Saving…' : 'Save changes'}
        secondaryButtonText="Cancel"
        primaryButtonDisabled={saving}
        onRequestClose={onClose}
        onRequestSubmit={() => void save()}
    >
        <div className="stack">
            {error && <InlineNotification kind="error" title="Could not save" subtitle={error} hideCloseButton />}
            <div className="form-grid">
                <TextInput id="ed-qty" labelText={`Available quantity (${material.unit})`} type="number" step="any" min="0" value={availableQty} onChange={e => setAvailableQty(e.target.value)} />
                <Select id="ed-status" labelText="Status" value={status} onChange={e => setStatus(e.target.value as MaterialStatus)}>
                    <SelectItem value="available" text="Available" />
                    <SelectItem value="in_use" text="In use" />
                    <SelectItem value="depleted" text="Depleted" />
                    <SelectItem value="transferred" text="Transferred" />
                </Select>
            </div>
            <div className="form-grid">
                <TextInput id="ed-po" labelText="Purchase order (PO)" value={purchaseOrder} onChange={e => setPurchaseOrder(e.target.value)} />
                <TextInput id="ed-wo" labelText="Work order (WO)" value={workOrder} onChange={e => setWorkOrder(e.target.value)} />
            </div>
            <div className="form-grid">
                <Select id="ed-sup" labelText="Supplier (catalog)" value={supplierId} onChange={e => setSupplierId(e.target.value)}>
                    <SelectItem value="" text="Other / unlinked" />
                    {suppliers.map(p => <SelectItem key={p.id} value={String(p.id)} text={p.name} />)}
                </Select>
                {!supplierId && <TextInput id="ed-sup-txt" labelText="Supplier (text)" value={supplierText} onChange={e => setSupplierText(e.target.value)} />}
            </div>
            <div className="form-grid">
                <Select id="ed-owner" labelText="Owner" value={ownerId} onChange={e => setOwnerId(e.target.value)}>
                    {owners.map(p => <SelectItem key={p.id} value={String(p.id)} text={p.name} />)}
                </Select>
                <TextInput id="ed-loc" labelText="Location" value={location} onChange={e => setLocation(e.target.value)} />
            </div>
            <Checkbox id="ed-used" labelText="Reset idle counter (used today)" checked={markUsed} onChange={(_, { checked }) => setMarkUsed(checked)} />
            <Checkbox id="ed-share" labelText="Shareable with teammates" checked={shareable} onChange={(_, { checked }) => setShareable(checked)} />
            <TextArea id="ed-notes" labelText="Notes" rows={2} value={notes} onChange={e => setNotes(e.target.value)} />
        </div>
    </Modal>;
}

function RequestMaterialModal({ material, onClose, onSent }: {
    material: SalesMaterial;
    onClose: () => void;
    onSent: () => void;
}) {
    const [quantity, setQuantity] = useState(String(Number(material.available_quantity)));
    const [targetWo, setTargetWo] = useState('');
    const [message, setMessage] = useState('');
    const [error, setError] = useState<string | null>(null);
    const [sending, setSending] = useState(false);

    async function send() {
        setSending(true);
        setError(null);
        try {
            await requestJson(`/api/material/${material.id}/request`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    requested_quantity: Number(quantity),
                    target_work_order: targetWo || null,
                    message: message || null,
                }),
            });
            onSent();
        } catch (err) {
            setError(err instanceof ApiError ? err.message : errorMessage(err));
        } finally {
            setSending(false);
        }
    }

    return <Modal
        open
        modalHeading={`Request material from ${material.owner}`}
        primaryButtonText={sending ? 'Sending…' : 'Send request'}
        secondaryButtonText="Cancel"
        primaryButtonDisabled={sending || !(Number(quantity) > 0)}
        onRequestClose={onClose}
        onRequestSubmit={() => void send()}
    >
        <div className="stack">
            {error && <InlineNotification kind="error" title="Could not send" subtitle={error} hideCloseButton />}
            <p>
                <strong>{material.description}</strong> · Available: <span className="mono">{formatQuantity(Number(material.available_quantity))} {material.unit}</span>
                {material.idle_days > 0 ? ` · ${material.idle_days} days idle` : ''}
            </p>
            <div className="form-grid">
                <TextInput id="req-qty" labelText={`Quantity needed (${material.unit})`} type="number" step="any" min="0.001" max={material.available_quantity} value={quantity} onChange={e => setQuantity(e.target.value)} />
                <TextInput id="req-wo" labelText="Target work order" placeholder="e.g. WO-910" value={targetWo} onChange={e => setTargetWo(e.target.value)} />
            </div>
            <TextArea id="req-msg" labelText="Message (optional)" rows={2} value={message} onChange={e => setMessage(e.target.value)} />
        </div>
    </Modal>;
}
