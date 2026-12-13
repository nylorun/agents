/**
 * What the file systems a sandbox's disk lives on take (constants fixed by a standard, not
 * limits): artifact names and folder paths are written as file names and paths there, when an
 * artifact is copied into a sandbox, a folder unpacked, a skill mounted or a file downloaded.
 */

/**
 * The longest file name: `NAME_MAX`, 255 on ext4, XFS, APFS and NTFS (POSIX `<limits.h>`).
 */
export const FILE_NAME_MAX = 255;

/**
 * The longest path: `PATH_MAX` of macOS (1024, `<sys/syslimits.h>`), the smallest of the
 * systems an agent folder is written on (Linux's is 4096).
 */
export const FILE_PATH_MAX = 1024;

/**
 * The longest target a symbolic link of a folder artifact may name: Linux's `PATH_MAX` (4096,
 * `<linux/limits.h>`), the most `symlink(2)` stores, since a sandbox's disk is a Linux file system.
 */
export const LINK_TARGET_MAX = 4096;
