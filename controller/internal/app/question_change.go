package app

import "github.com/yttydcs/forkself/controller/internal/contract"

// Invalidates the owner's open questions. Contents are always loaded through
// the authenticated interactions endpoint.
func questionChange(owner string) contract.CommittedChanges {
	return contract.CommittedChanges{{Kind: "question", ID: contract.EntityID(owner), LastSequence: 1}}
}
