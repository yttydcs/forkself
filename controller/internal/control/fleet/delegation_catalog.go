package fleet

import (
	"context"
	"encoding/json"
	"github.com/yttydcs/forkself/controller/internal/pgutil"
)

// DelegationCatalog exposes identifiers for selecting a model, never the
// current account, permission mode, provider metadata or arbitrary defaults.
type DelegationCatalog struct {
	HarnessID      string            `json:"harnessId"`
	State          string            `json:"state"`
	FetchedAt      string            `json:"fetchedAt,omitempty"`
	DefaultModelID string            `json:"defaultModelId,omitempty"`
	ModelSelection bool              `json:"modelSelection"`
	Models         []DelegationModel `json:"models,omitempty"`
}

type DelegationModel struct {
	ID      string              `json:"id"`
	Options map[string][]string `json:"options,omitempty"`
}

// The caller has already resolved the allowed machine/workspace pairs. Read
// each observed catalog once without starting probes across a whole fleet.
func (r *Repository) DelegationCatalogs(ctx context.Context, machines []string, harness string) (map[string]DelegationCatalog, error) {
	out := make(map[string]DelegationCatalog, len(machines))
	if len(machines) == 0 {
		return out, nil
	}
	for _, id := range machines {
		out[id] = DelegationCatalog{HarnessID: harness, State: "unloaded"}
	}
	rows, err := pgutil.Executor(ctx, r.pool).Query(ctx, `SELECT `+catalogColumns+` FROM aib_cp_catalog_records WHERE machine_id=ANY($1) AND harness_id=$2`, machines, harness)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		c, err := scanCatalog(rows)
		if err != nil {
			return nil, err
		}
		d, err := c.delegationCatalog()
		if err != nil {
			return nil, err
		}
		out[c.MachineID] = d
	}
	return out, rows.Err()
}

func (c Catalog) delegationCatalog() (DelegationCatalog, error) {
	d := DelegationCatalog{HarnessID: c.HarnessID, State: "unloaded", FetchedAt: c.FetchedAt}
	if c.Invalidated {
		d.State = "invalidated"
		return d, nil
	}
	if len(c.Snapshot) == 0 {
		return d, nil
	}
	var s catalogSnapshot
	if err := json.Unmarshal(c.Snapshot, &s); err != nil {
		return d, err
	}
	if !s.Capabilities.Models || len(s.Models) == 0 {
		return d, nil
	}
	d.State, d.ModelSelection, d.DefaultModelID = "cached", s.Capabilities.ModelSelection, s.DefaultModelID
	for _, m := range s.Models {
		model := DelegationModel{ID: catalogModelID(m)}
		if len(m["configOptions"]) == 0 && model.ID == s.DefaultModelID {
			m["configOptions"] = s.ConfigOptions
		}
		options, err := effortOptions(m)
		if err != nil {
			return d, err
		}
		for _, o := range options {
			if o.ID == "" {
				continue
			}
			for _, v := range o.Options {
				if model.Options == nil {
					model.Options = map[string][]string{}
				}
				model.Options[o.ID] = append(model.Options[o.ID], v.Value)
			}
		}
		d.Models = append(d.Models, model)
	}
	return d, nil
}
