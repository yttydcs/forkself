-- Remember initialization independently of the route so explicit deletion survives restarts.
ALTER TABLE aib_cp_projects ADD COLUMN case_route_initialized boolean NOT NULL DEFAULT false;
