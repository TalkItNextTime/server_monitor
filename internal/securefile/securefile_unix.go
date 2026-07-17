//go:build unix

package securefile

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"os"

	"golang.org/x/sys/unix"
)

func ensureDir(dir string) error {
	info, err := os.Lstat(dir)
	if os.IsNotExist(err) {
		if err := os.MkdirAll(dir, 0o700); err != nil {
			return err
		}
		info, err = os.Lstat(dir)
	}
	if err != nil {
		return err
	}
	if info.Mode()&os.ModeSymlink != 0 || !info.IsDir() {
		return errors.New("path is not a regular directory")
	}
	if err := os.Chmod(dir, 0o700); err != nil {
		return err
	}
	return nil
}

func checkFile(path string, info os.FileInfo) error {
	if !info.Mode().IsRegular() {
		return fmt.Errorf("%s is not a regular file", path)
	}
	if info.Mode().Perm()&0o077 != 0 {
		return fmt.Errorf("%s is group or world accessible", path)
	}
	return nil
}

// inspect verifies the existing target (if any) through dirfd without following symlinks.
func inspect(dirFD int, target string) error {
	var st unix.Stat_t
	err := unix.Fstatat(dirFD, target, &st, unix.AT_SYMLINK_NOFOLLOW)
	if errors.Is(err, unix.ENOENT) {
		return nil
	}
	if err != nil {
		return err
	}
	if st.Mode&unix.S_IFMT != unix.S_IFREG {
		return errors.New("existing file is not a regular file")
	}
	if st.Mode&0o077 != 0 {
		return errors.New("existing file is group or world accessible")
	}
	if st.Uid != uint32(os.Geteuid()) {
		return errors.New("existing file is not owned by current effective user")
	}
	return nil
}

func atomicSave(dir, target string, data []byte) error {
	if err := ensureDir(dir); err != nil {
		return err
	}

	dirFD, err := unix.Open(dir, unix.O_RDONLY|unix.O_DIRECTORY|unix.O_NOFOLLOW|unix.O_CLOEXEC, 0)
	if err != nil {
		return err
	}
	defer unix.Close(dirFD)

	var dirStat unix.Stat_t
	if err := unix.Fstat(dirFD, &dirStat); err != nil {
		return err
	}
	if dirStat.Mode&0o777 != 0o700 || dirStat.Uid != uint32(os.Geteuid()) {
		return errors.New("unsafe state directory")
	}
	if err := inspect(dirFD, target); err != nil {
		return err
	}

	var (
		tmpName string
		fd      = -1
	)
	for range 100 {
		var b [12]byte
		if _, err := rand.Read(b[:]); err != nil {
			return err
		}
		tmpName = target + ".tmp." + hex.EncodeToString(b[:])
		fd, err = unix.Openat(dirFD, tmpName, unix.O_WRONLY|unix.O_CREAT|unix.O_EXCL|unix.O_NOFOLLOW|unix.O_CLOEXEC, 0o600)
		if errors.Is(err, unix.EEXIST) {
			continue
		}
		break
	}
	if err != nil {
		return err
	}

	exists := true
	defer func() {
		if fd >= 0 {
			_ = unix.Close(fd)
		}
		if exists {
			_ = unix.Unlinkat(dirFD, tmpName, 0)
		}
	}()

	remaining := data
	for len(remaining) > 0 {
		n, writeErr := unix.Write(fd, remaining)
		if writeErr != nil {
			return writeErr
		}
		remaining = remaining[n:]
	}
	if err := unix.Fsync(fd); err != nil {
		return err
	}
	if err := unix.Close(fd); err != nil {
		return err
	}
	fd = -1

	// Re-check the final path immediately before rename to shrink the race window.
	if err := inspect(dirFD, target); err != nil {
		return err
	}
	if err := unix.Renameat(dirFD, tmpName, dirFD, target); err != nil {
		return err
	}
	exists = false
	return unix.Fsync(dirFD)
}
