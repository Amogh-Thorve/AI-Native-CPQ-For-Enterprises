export type CustomerType = "BUSINESS" | "INDIVIDUAL";
export type CustomerStatus = "PROSPECT" | "ACTIVE" | "INACTIVE" | "ARCHIVED";
export type AddressType = "BILLING" | "SHIPPING";

export interface ContactRead {
  id: number;
  customer_id: number;
  first_name: string;
  last_name: string;
  email: string;
  phone?: string | null;
  is_primary: boolean;
  created_at: string;
}

export interface ContactCreate {
  first_name: string;
  last_name: string;
  email: string;
  phone?: string | null;
  is_primary: boolean;
}

export interface CustomerAddressRead {
  id: number;
  customer_id: number;
  address_type: AddressType;
  line1: string;
  line2?: string | null;
  city: string;
  state: string;
  postal_code: string;
  country: string;
  is_primary: boolean;
  created_at: string;
}

export interface CustomerAddressCreate {
  address_type: AddressType;
  line1: string;
  line2?: string | null;
  city: string;
  state: string;
  postal_code: string;
  country: string;
  is_primary: boolean;
}

export interface CustomerRead {
  id: number;
  tenant_id: string;
  customer_number: string;
  legal_name: string;
  display_name?: string | null;
  email?: string | null;
  phone?: string | null;
  website?: string | null;
  industry?: string | null;
  customer_type: CustomerType;
  status: CustomerStatus;
  owner_id?: string | null;
  created_at: string;
  updated_at: string;
  deleted_at?: string | null;
  deleted_by?: string | null;
  contacts: ContactRead[];
  addresses: CustomerAddressRead[];
}

export interface CustomerCreate {
  customer_number: string;
  legal_name: string;
  display_name?: string | null;
  email?: string | null;
  phone?: string | null;
  website?: string | null;
  industry?: string | null;
  customer_type: CustomerType;
  status: CustomerStatus;
  owner_id?: string | null;
}

export interface CustomerUpdate {
  customer_number?: string | null;
  legal_name?: string | null;
  display_name?: string | null;
  email?: string | null;
  phone?: string | null;
  website?: string | null;
  industry?: string | null;
  customer_type?: CustomerType | null;
  status?: CustomerStatus | null;
  owner_id?: string | null;
}

export interface CustomerListResponse {
  items: CustomerRead[];
  total: number;
  page: number;
  page_size: number;
  pages: number;
}

export interface CustomerStatusBreakdown {
  status: string;
  count: number;
  percentage: number;
}

export interface CustomerTypeBreakdown {
  customer_type: string;
  count: number;
  percentage: number;
}

export interface IndustryAnalyticsItem {
  industry: string;
  customer_count: number;
  open_pipeline: number;
  won_revenue: number;
}

export interface CountryAnalyticsItem {
  country: string;
  customer_count: number;
}

export interface MonthlyCustomerPoint {
  month: string;
  new_customers: number;
  won_revenue: number;
  quotes_created: number;
}

export interface TopCustomerAnalyticsItem {
  id: number;
  customer_number: string;
  name: string;
  industry?: string | null;
  status: string;
  customer_type: string;
  contacts_count: number;
  quote_count: number;
  open_pipeline: number;
  won_revenue: number;
  orders_count: number;
  orders_value: number;
  last_quote_at?: string | null;
}

export interface CustomerAttentionItem {
  id: number;
  customer_number: string;
  name: string;
  status: string;
  industry?: string | null;
  reason: string;
  open_pipeline: number;
  quote_count: number;
  contacts_count: number;
}

export interface CustomerAnalyticsFilters {
  days?: number | null;
  status?: string | null;
  customer_type?: string | null;
  industry?: string | null;
}

export interface CustomerAnalyticsResponse {
  total_customers: number;
  active_customers: number;
  prospect_customers: number;
  inactive_customers: number;
  archived_customers: number;
  new_customers_this_month: number;
  new_customers_last_month: number;
  new_customers_in_window: number;
  total_contacts: number;
  customers_with_contacts: number;
  contact_coverage_percent: number;
  total_open_pipeline: number;
  total_won_revenue: number;
  total_orders_value: number;
  total_orders_count: number;
  total_quotes_count: number;
  average_deal_size?: number | null;
  quote_win_rate_percent?: number | null;
  available_industries: string[];
  by_status: CustomerStatusBreakdown[];
  by_type: CustomerTypeBreakdown[];
  by_industry: IndustryAnalyticsItem[];
  by_country: CountryAnalyticsItem[];
  monthly: MonthlyCustomerPoint[];
  top_customers: TopCustomerAnalyticsItem[];
  attention_accounts: CustomerAttentionItem[];
  applied_filters: CustomerAnalyticsFilters;
}
