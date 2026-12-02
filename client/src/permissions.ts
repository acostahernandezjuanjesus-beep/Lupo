import type { Role } from './types';

/**
 * Client-side role permissions in one place.
 *
 * Real authorization always lives on the server (auth.js / index.js / material.js);
 * this only avoids offering screens or actions that the server would reject.
 *
 * Role hierarchy:
 *  - operator:    inventory (no costs), record movements, scan, own movements, material requests
 *  - storekeeper: everything above + purchases, suppliers, invoices, requisition, request queue, prices
 *  - sales:       everything in storekeeper + Material module (PO/supplier/WO tracking & peer transfers);
 *                 no access to People, System, or admin-only actions
 *  - admin:       everything, including Material, People, and System
 *  - technician:  System only (diagnostics and user audit log)
 */

export const ORDERED_ROLES: Role[] = ['operator', 'storekeeper', 'sales', 'admin', 'technician'];

export const ROLE_LABEL: Record<Role, string> = {
    operator: 'Operator',
    storekeeper: 'Storekeeper',
    sales: 'Sales',
    admin: 'Admin',
    technician: 'Technician',
};

export const isAdmin = (role: Role): boolean => role === 'admin';
export const isTechnician = (role: Role): boolean => role === 'technician';
export const isOperator = (role: Role): boolean => role === 'operator';

/** Storekeeper, Sales, and Admin share operational, inventory-edit, and purchasing screens. */
export const canStorekeep = (role: Role): boolean => role === 'storekeeper' || role === 'sales' || role === 'admin';

/** Only Sales and Admin see and manage the Sales Material module. */
export const canSalesMaterial = (role: Role): boolean => role === 'sales' || role === 'admin';
