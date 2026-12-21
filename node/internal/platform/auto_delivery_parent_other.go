//go:build !linux

package platform

import "os"

func autoDeliveryParent(base, rel string) (*os.Root, error) {
	return walkAutoDeliveryParent(base, rel)
}
