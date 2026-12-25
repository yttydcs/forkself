package app

import "testing"

func TestAppPostgresRecoveryAccess(t *testing.T) {
	const rejected = `{"ok":false,"error":"session is not owned by this Node instance; resume native history in a new supported session"}`
	for _, name := range []string{"auto-approve disabled", "share revoked"} {
		t.Run(name, func(t *testing.T) {
			_, owner, node, base, token, project, open := setupWorkProject(t)
			id, _ := open("Delivery permissions")
			route := "/api/v1/sessions/" + id
			ack := func(cmd map[string]any, result string) {
				t.Helper()
				node.request("POST", base+"/commands/"+cmd["id"].(string)+"/result", result, token, "", 200)
			}
			node.request("POST", base+"/sessions/"+id+"/events", `{"events":[
				{"eventId":"caps","type":"capabilities","data":{"prompt":true,"resume":true}},
				{"eventId":"native","type":"native_session","data":{"nativeSessionId":"original"}}
			]}`, token, "", 200)

			var share string
			if name == "share revoked" {
				invite := owner.account("/api/v1/projects/"+project+"/invitations", `{"role":"viewer","permanent":true}`, 201)["inviteToken"].(string)
				sender := &client{testing: t, url: owner.url}
				sender.signIn("register", "recovery-viewer@example.test", invite)
				share = owner.account(route+"/shares", `{"scope":"project","audience":"all","contentMode":"live","permission":"write"}`, 201)["share"].(map[string]any)["id"].(string)
				sender.account(route+"/open-share", "{}", 200)
				sender.account(route+"/messages", `{"text":"Shared instruction"}`, 202)
			} else {
				owner.account(route+"/messages", `{"text":"Owner instruction","autoApprove":true}`, 202)
			}
			first := waitNodeCommand(t, node, base, token, "message")
			ack(first, rejected)
			wake := waitNodeCommand(t, node, base, token, "open")

			// Change access while the open is outstanding so delivery cannot race the change.
			if share != "" {
				owner.account(route+"/shares/"+share+"/revoke", "{}", 200)
				owner.account(route+"/messages", `{"text":"Owner instruction","queueIfBusy":true}`, 202)
			} else {
				if wake["payload"].(map[string]any)["autoApprove"] != true {
					t.Fatal("expected auto-approve to be enabled before the owner disables it")
				}
				owner.account(route+"/auto-approve", `{"autoApprove":false}`, 200)
			}
			ack(wake, `{"ok":true}`)
			if share == "" {
				change := waitNodeCommand(t, node, base, token, "set_auto_approve")
				if change["payload"].(map[string]any)["autoApprove"] != false {
					t.Fatal("Node did not receive the updated approval setting")
				}
				ack(change, `{"ok":true}`)
			}
			next := waitNodeCommand(t, node, base, token, "message")
			payload := next["payload"].(map[string]any)
			if next["sessionId"] != id || next["id"] == first["id"] || payload["text"] != "Owner instruction" || payload["autoApprove"] == true {
				t.Fatal("delivery reused revoked access or stale approval settings", next)
			}
			ack(next, `{"ok":true}`)
		})
	}
}
