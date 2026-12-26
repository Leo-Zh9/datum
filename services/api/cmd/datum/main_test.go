package main

import (
	"bytes"
	"cmp"
	"encoding/binary"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func TestHydrateGitLFSLeavesRegularSTEPAlone(t *testing.T) {
	path := filepath.Join(t.TempDir(), "model.step")
	want := "ISO-10303-21;\nDATA;\nENDSEC;\nEND-ISO-10303-21;\n"
	if err := os.WriteFile(path, []byte(want), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := hydrateGitLFS(path, "base", "model.step"); err != nil {
		t.Fatal(err)
	}
	got, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if string(got) != want {
		t.Fatalf("regular STEP file changed: got %q, want %q", got, want)
	}
}

func TestHydrateGitLFSExpandsPointer(t *testing.T) {
	bin := t.TempDir()
	fakeGit := filepath.Join(bin, "git")
	script := "#!/bin/sh\n[ \"$1\" = lfs ] && [ \"$2\" = smudge ] || exit 2\ncat >/dev/null\nprintf 'hydrated STEP geometry\\n'\n"
	if err := os.WriteFile(fakeGit, []byte(script), 0o700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))

	path := filepath.Join(t.TempDir(), "model.step")
	pointer := gitLFSPointer + "oid sha256:0123456789abcdef\nsize 23\n"
	if err := os.WriteFile(path, []byte(pointer), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := hydrateGitLFS(path, "base", "model.step"); err != nil {
		t.Fatal(err)
	}
	got, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if string(got) != "hydrated STEP geometry\n" {
		t.Fatalf("pointer was not expanded: got %q", got)
	}
}

func TestTimeLimit(t *testing.T) {
	if args := os.Getenv("TEST_DATUM_ARGS"); args != "" { // the command under test
		os.Args = append([]string{"datum"}, strings.Split(args, " ")...)
		main()
		return
	}
	root := t.TempDir()
	tool := filepath.Join(root, "datum-geom")
	// The files hold one word. Reading "stuck" hangs, and so does every shape check.
	script := `#!/bin/sh
case $1 in
version) echo '{}' ;;
extract)
  shape=$(cat "$2")
  if [ "$shape" = stuck ]; then sleep 300; fi
  if [ "$shape" = lost ]; then echo '{"error": {"code": "damaged", "message": "the file is cut off"}}'; exit 2; fi
  if [ "$shape" = pale ]; then pale='"damaged":true,'; shape=old; fi
  printf '{"format":"datum.extraction/1",%s"roots":["d1"],"definitions":[{"key":"d1","name":"cover","kind":"part","geometry":"%s","props":{"volume":1}}]}' "$pale" "$shape" > "$3/extraction.json" ;;
*) sleep 300 ;;
esac
`
	if err := os.WriteFile(tool, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	// Git LFS may be missing here. Every pointer stands for a file that holds "old".
	realGit, err := exec.LookPath("git")
	if err != nil {
		t.Fatal(err)
	}
	fakeGit := "#!/bin/sh\nif [ \"$1\" = lfs ]; then cat > /dev/null; printf old; else exec '" + realGit + "' \"$@\"; fi\n"
	if err := os.WriteFile(filepath.Join(root, "git"), []byte(fakeGit), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", root+string(os.PathListSeparator)+os.Getenv("PATH"))
	repo := filepath.Join(root, "repo")
	os.MkdirAll(filepath.Join(repo, "prints"), 0o755)
	os.MkdirAll(filepath.Join(repo, "drucke"), 0o755)
	git := func(args ...string) {
		cmd := exec.Command("git", append([]string{"-c", "user.name=Test", "-c", "user.email=test@example.invalid"}, args...)...)
		cmd.Dir = repo
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("git %v: %v\n%s", args, err, out)
		}
	}
	git("init", "-q")
	if err := os.WriteFile(filepath.Join(repo, "lfs.step"), []byte(gitLFSPointer+"oid sha256:0\nsize 3\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	for _, texts := range [][3]string{{"old", "old", box(1, 1, 1)}, {"new", "stuck", box(9, 9, 9)}} {
		for i, name := range []string{"a.step", "b.step", "prints/![x](y).stl", "drucke/Gehäuse.STL"} {
			if err := os.WriteFile(filepath.Join(repo, name), []byte(texts[min(i, 2)]), 0o644); err != nil {
				t.Fatal(err)
			}
		}
		git("add", ".")
		git("commit", "-qm", "Next")
	}
	for name, text := range map[string]string{"old.step": "old", "lost.step": "lost", "pale.step": "pale"} {
		if err := os.WriteFile(filepath.Join(repo, name), []byte(text), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	git("add", ".")
	git("commit", "-qm", "Damaged")
	git("tag", "damaged")
	git("checkout", "-q", "HEAD~")
	if err := os.WriteFile(filepath.Join(root, "lost.step"), []byte("lost"), 0o644); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"old", "new"} {
		os.Mkdir(filepath.Join(root, name), 0o755)
		if err := os.WriteFile(filepath.Join(root, name, "a.step"), []byte(name), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	for _, c := range []struct {
		args, want string
		code       int
	}{
		{"git -time-limit 2s HEAD~ HEAD a.step", "| geometry inconclusive | `cover` | the shape check ran out of time", 0},
		{"git -time-limit 2s -json-output ../a.json HEAD~ HEAD a.step", "ran out of time", 0},
		{"reprint -stl prints -report ../a.json HEAD~ HEAD a.step", "| `cover` | the shape check ran out of time |", 0},
		{"reprint -stl prints -report ../a.json HEAD~ HEAD a.step", "\n- `prints/![x](y).stl`\n", 0},
		{"reprint -stl drucke -report ../a.json HEAD~ HEAD a.step", "\n- `drucke/Gehäuse.STL`\n", 0},
		{"reprint -stl prints HEAD~ HEAD lfs.step", "\n- `prints/![x](y).stl`\n", 0},
		{"diff -time-limit 2s -json-output ../b.json -revisions 0123456789abc,HEAD ../old/a.step ../new/a.step", "`a.step` (0123456789) → `a.step` (HEAD)", 0},
		{"reprint -stl prints -report ../b.json HEAD~ HEAD a.step", "| `cover` | the shape check ran out of time |", 0},
		{"git -time-limit 2s HEAD~ HEAD b.step", "datum: reading head.step: ran out of time", 124},
		{"git -time-limit -1s HEAD~ HEAD b.step", "ran out of time", 124},
		{"git damaged damaged old.step lost.step", "the new file is cut off\n", 66},
		{"git damaged damaged lost.step old.step", "the old file is cut off\n", 66},
		{"git damaged damaged old.step pale.step", "At least one STEP file is damaged.", 0},
		{"diff ../old/a.step ../lost.step", "the new file is cut off\n", 66},
		{"diff ../lost.step ../old/a.step", "the old file is cut off\n", 66},
		{"analyze ../lost.step", "lost.step: the file is cut off", 66},
	} {
		cmd := exec.Command(os.Args[0], "-test.run=^TestTimeLimit$")
		cmd.Dir = repo
		cmd.Env = append(os.Environ(), "TEST_DATUM_ARGS="+c.args, "DATUM_GEOM="+tool, "DATUM_CACHE="+t.TempDir())
		out, err := cmd.CombinedOutput()
		if exit := (&exec.ExitError{}); err != nil && !errors.As(err, &exit) {
			t.Fatal(err)
		}
		if code := cmd.ProcessState.ExitCode(); code != c.code || !strings.Contains(string(out), c.want) {
			t.Errorf("%s: exit %d\n%s", c.args, code, out)
		}
	}
}

// box is a binary STL.
func box(a, b, c float32) string {
	corner := func(i int) [3]float32 {
		return [3]float32{a * float32(i>>2&1), b * float32(i>>1&1), c * float32(i&1)}
	}
	out := bytes.NewBuffer(make([]byte, 80))
	binary.Write(out, binary.LittleEndian, uint32(12))
	for _, q := range [][4]int{{0, 1, 3, 2}, {4, 6, 7, 5}, {0, 4, 5, 1}, {2, 3, 7, 6}, {0, 2, 6, 4}, {1, 5, 7, 3}} {
		for _, t := range [][3]int{{q[0], q[1], q[2]}, {q[0], q[2], q[3]}} {
			out.Write(make([]byte, 12))
			binary.Write(out, binary.LittleEndian, [3][3]float32{corner(t[0]), corner(t[1]), corner(t[2])})
			out.Write(make([]byte, 2))
		}
	}
	return out.String()
}

func TestReprint(t *testing.T) {
	if args := os.Getenv("TEST_DATUM_ARGS"); args != "" { // the command under test
		os.Args = append([]string{"datum"}, strings.Split(args, " ")...)
		main()
		return
	}
	root := t.TempDir()
	write := func(name, text string, mode os.FileMode) {
		t.Helper()
		if err := os.MkdirAll(filepath.Dir(filepath.Join(root, name)), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(root, name), []byte(text), mode); err != nil {
			t.Fatal(err)
		}
	}
	realGit, err := exec.LookPath("git")
	if err != nil {
		t.Fatal(err)
	}
	// The store has one file, "sha256:old". The log tells how often a file was asked for.
	write("bin/git", `#!/bin/sh
if [ "$1" != lfs ]; then exec '`+realGit+`' "$@"; fi
echo load >> '`+root+`/log'
if grep -q sha256:old; then cat '`+root+`/store'; else echo "object does not exist" >&2; exit 2; fi
`, 0o755)
	write("store", box(10, 10, 10), 0o644)
	// A STEP file holds the volume and the area of its part. A second one is not used, but a report can name it.
	write("bin/datum-geom", `#!/bin/sh
case $1 in
version) echo '{}' ;;
extract) printf '{"format":"datum.extraction/1","roots":["d1"],"definitions":[{"key":"d1","name":"cover","kind":"part","geometry":"g","props":{"volume":%s,"area":%s}},{"key":"d2","name":"lid","kind":"part","geometry":"h","props":{"volume":2000,"area":1000}}]}' $(cat "$2") > "$3/extraction.json" ;;
esac
`, 0o755)
	t.Setenv("PATH", filepath.Join(root, "bin")+string(os.PathListSeparator)+os.Getenv("PATH"))
	old, now := box(10, 10, 10), box(10, 10, 20)
	lfs := func(id string) string { return gitLFSPointer + "oid sha256:" + id + "\nsize 684\n" }
	type files map[string]string // the prints; "a.step" is the part when it is not the usual one
	const limit = "Compare the surfaces before printing."
	const stale, reprint, none = "**Possible outdated prints", "**Changed STL files to review", "**Changed parts with no matching STL (not printed, or the STL is missing"
	for i, c := range []struct {
		name         string
		before, head files
		dir          string
		want, not    []string
		loads        int
		change       string // when it is not a changed shape
	}{
		{"unchanged", files{"a.stl": old}, files{"a.stl": old}, "", []string{stale, "| `prints/a.stl` |"}, []string{"could not be read"}, 0, ""},
		{"updated", files{"a.stl": old}, files{"a.stl": now}, "", []string{reprint, "| `prints/a.stl` |"}, []string{stale}, 0, ""},
		// As in the fixtures c15 (mirrored bracket) and c16 (hole moved), where the print has the old shape.
		{"edit that keeps volume and area", files{"a.stl": old}, files{"a.step": "1000.0 600", "a.stl": old}, "",
			[]string{"**Unchanged STL files to verify", "| `prints/a.stl` |", limit}, []string{"No reprint", stale, reprint}, 0, ""},
		{"both revisions have candidates", files{"old.stl": old, "new.stl": now}, files{"old.stl": old, "new.stl": now}, "",
			[]string{stale, "**Unchanged STL files to verify", "| `prints/old.stl` |", "| `prints/new.stl` |"}, []string{"No reprint"}, 0, ""},
		{"several close sizes", files{"exact.stl": now, "near.stl": box(10, 10, 19.9)}, files{"exact.stl": now, "near.stl": box(10, 10, 19.9)}, "",
			[]string{"**Unchanged STL files to verify", "| `prints/exact.stl` |", "| `prints/near.stl` |"}, []string{"No reprint"}, 0, ""},
		{"no clear answer", files{"a.stl": old}, files{"a.step": "1000.0 600", "a.stl": old}, "",
			[]string{limit, "**Not known (", "| `cover` | the shape check gave no clear answer | `prints/a.stl` |"}, []string{"No print to make"}, 0, `"category":"geometry_inconclusive","level":"definition","base":"d1","head":"d1"`},
		{"other name", files{"a.stl": old}, files{"a.step": "1000.0 600", "a.stl": old}, "", []string{limit, "\nNo print to make again was found.\n"}, []string{"**Not known"}, 0, `"category":"metadata_changed","level":"definition","base":"d1","head":"d1"`},
		{"two parts can be the one before", files{"a.stl": old}, files{"a.step": "1000.0 600", "a.stl": old, "b.stl": now}, "",
			[]string{limit, "**Not known (", "| `cover` | more than one plausible match; needs confirmation | `prints/a.stl`, `prints/b.stl` |"}, []string{"No print to make", "STL files changed in git"}, 0,
			`"category":"unresolved_identity","level":"definition","base":"d1","head":"d1","evidence":[{"base":"d1","head":"d1","score":0.9},{"base":"d1","head":"d2","score":0.9}]`},
		{"placement not matched", files{"a.stl": old}, files{"a.step": "1000.0 600", "a.stl": old}, "", []string{"\nNo print to make again was found.\n"}, []string{"**Not known"}, 0,
			`"category":"unresolved_identity","level":"instance","base":"e1","head":"e1"`},
		{"replaced by something else", files{"a.stl": old}, files{"a.stl": box(1, 2, 3)}, "", []string{none + ")**", "\n- `prints/a.stl`\n"}, []string{stale}, 0, ""},
		{"damaged", files{"a.stl": old, "b.stl": box(1, 2, 3)}, files{"a.stl": "solid", "b.stl": box(1, 2, 3)}, "",
			[]string{"**1 of 2 STL files could not be read.**", "Git LFS could not load them: `prints/a.stl`.", none + ", or it could not be read)**"}, []string{stale, "\n- `prints/a.stl`"}, 0, ""},
		{"in Git LFS", files{"a.stl": lfs("old"), "b.stl": lfs("old")}, files{"a.stl": lfs("old"), "b.stl": box(1, 2, 3)}, "", []string{stale}, []string{"could not be read"}, 1, ""},
		{"gone from the store", files{"a.stl": lfs("gone")}, files{"a.stl": lfs("gone")}, "", []string{"**No prints checked.** None of the STL files in `prints` could be read (1).", "object does not exist"}, []string{none, stale}, 2, ""},
		{"folder deleted", files{"a.stl": old}, files{}, "", []string{"`prints` holds no STL file in HEAD. It had 1 in HEAD~."}, []string{"Check the name"}, 0, ""},
		{"no such folder", files{"a.stl": old}, files{"a.stl": old}, "nope", []string{"`nope` holds no STL file in HEAD. Check the name of the folder."}, nil, 0, ""},
		{"outside", files{"a.stl": old}, files{"a.stl": old}, "../prints", []string{"**No prints checked.** `../prints` is not a folder in the repository."}, nil, 0, ""},
	} {
		t.Run(c.name, func(t *testing.T) {
			repo := filepath.Join("repos", fmt.Sprint(i))
			git := func(args ...string) {
				t.Helper()
				cmd := exec.Command("git", append([]string{"-c", "user.name=Test", "-c", "user.email=test@example.invalid"}, args...)...)
				cmd.Dir = filepath.Join(root, repo)
				if out, err := cmd.CombinedOutput(); err != nil {
					t.Fatalf("git %v: %v\n%s", args, err, out)
				}
			}
			for n, prints := range []files{c.before, c.head} {
				write(repo+"/a.step", cmp.Or(prints["a.step"], []string{"1000 600", "2000 1000"}[n]), 0o644)
				if n == 0 {
					git("init", "-q")
				}
				os.RemoveAll(filepath.Join(root, repo, "prints"))
				for name, text := range prints {
					if name != "a.step" {
						write(repo+"/prints/"+name, text, 0o644)
					}
				}
				git("add", "-A")
				git("commit", "-qm", "Next")
			}
			write("log", "", 0o644)
			write("report.json", `{"changes":[{"name":"cover",`+cmp.Or(c.change, `"category":"geometry_modified","level":"definition","base":"d1","head":"d1"`)+`}]}`, 0o644)
			dir := c.dir
			if dir == "" {
				dir = "prints"
			}
			cache := t.TempDir()
			datum := func(folder, args string) ([]byte, error) {
				cmd := exec.Command(os.Args[0], "-test.run=^TestReprint$")
				cmd.Dir = folder
				cmd.Env = append(os.Environ(), "TEST_DATUM_ARGS="+args,
					"DATUM_GEOM="+filepath.Join(root, "bin/datum-geom"), "DATUM_CACHE="+cache)
				return cmd.CombinedOutput()
			}
			// As for two STEP files in one review. The second one gets files and has no repository.
			for _, files := range []bool{false, true} {
				options, folder := " -report "+filepath.Join(root, "report.json"), filepath.Join(root, repo)
				args := "reprint -stl " + dir + options + " HEAD~ HEAD a.step"
				if files {
					taken := t.TempDir()
					if said, err := datum(folder, "prints -stl "+dir+" -out "+taken+"/prints HEAD~ HEAD"); err != nil {
						t.Fatalf("%v\n%s", err, said)
					}
					write("base.step", "1000 600", 0o644)
					write("head.step", cmp.Or(c.head["a.step"], "2000 1000"), 0o644)
					args, folder = "reprint -prints "+taken+"/prints"+options+" "+root+"/base.step "+root+"/head.step", taken
				}
				out, err := datum(folder, args)
				if err != nil {
					t.Fatalf("%v\n%s", err, out)
				}
				for _, want := range c.want {
					if !strings.Contains(string(out), want) {
						t.Errorf("no %q in\n%s", want, out)
					}
				}
				for _, not := range c.not {
					if strings.Contains(string(out), not) {
						t.Errorf("%q in\n%s", not, out)
					}
				}
			}
			log, err := os.ReadFile(filepath.Join(root, "log"))
			if loads := strings.Count(string(log), "load"); err != nil || loads != c.loads {
				t.Errorf("asked Git LFS %d times, want %d", loads, c.loads)
			}
		})
	}
}
