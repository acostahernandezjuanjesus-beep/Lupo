export type MaterialStatus = 'available' | 'in_use' | 'depleted' | 'transferred';

export type SalesMaterial = {
    id: number;
    description: string;
    product_id: number | null;
    initial_quantity: string;
    available_quantity: string;
    unit: string;
    purchase_order: string | null;
    supplier_id: number | null;
    supplier: string | null;
    supplier_text: string | null;
    work_order: string | null;
    location: string | null;
    owner_id: number;
    owner: string;
    arrival_date: string;
    last_used_at: string;
    idle_days: number;
    status: MaterialStatus;
    shareable: boolean;
    notes: string | null;
    created_by: number;
    created_by_name: string;
    created_at: string;
    pending_requests: number;
};

export type SalesOwner = {
    id: number;
    name: string;
    role: 'sales' | 'admin';
};

export type MaterialSummary = {
    total: number;
    active: number;
    idle_30: number;
    idle_60: number;
    shareable: number;
    requests_for_me: number;
};

export type MaterialResponse = {
    materials: SalesMaterial[];
    owners: SalesOwner[];
    summary: MaterialSummary;
};

export type TransferRequestStatus = 'pending' | 'approved' | 'rejected' | 'cancelled';

export type SalesMaterialRequest = {
    id: number;
    material_id: number;
    material_description: string;
    unit: string;
    purchase_order: string | null;
    source_work_order: string | null;
    supplier: string | null;
    current_available_quantity: string;
    requester_id: number;
    requester: string;
    owner_id: number;
    owner: string;
    requested_quantity: string;
    target_work_order: string | null;
    message: string | null;
    status: TransferRequestStatus;
    resolved_by: number | null;
    resolved_by_name: string | null;
    created_at: string;
    resolved_at: string | null;
};

export const MATERIAL_STATUS_LABEL: Record<MaterialStatus, string> = {
    available: 'Available',
    in_use: 'In use',
    depleted: 'Depleted',
    transferred: 'Transferred',
};

export const IDLE_WARN_DAYS = 30;
export const IDLE_ALERT_DAYS = 60;

export function idleLevel(days: number): 'normal' | 'warn' | 'alert' {
    if (days >= IDLE_ALERT_DAYS) return 'alert';
    if (days >= IDLE_WARN_DAYS) return 'warn';
    return 'normal';
}
