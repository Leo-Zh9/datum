package main

import (
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"maps"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/Leo-Zh9/datum/services/api/internal/diff"
	"github.com/Leo-Zh9/datum/services/api/internal/extraction"
	"github.com/Leo-Zh9/datum/services/api/internal/geomexec"
	"github.com/Leo-Zh9/datum/services/api/internal/report"
	"github.com/Leo-Zh9/datum/services/api/internal/stl"
)

// Shape tolerances for tying an STL to a STEP part. STL meshes approximate curved
// faces, so volume and area are compared loosely; mirror-image parts match each other.
const (
	stlVolumeTol = 0.02
	stlAreaTol   = 0.03
)

// prints is what the list of prints needs from the repository. The STL files are next to it, each under the
// name of its content in Git.
type prints struct {
	Dir     string
	Base    string // the commits, shortened
	Head    string
	Outside bool       // the folder is not in the repository
	Before  int        // STL files in Base, when Head has none
	Files   []*stlFile // in Head
	Changed []string   // everything in the folder that differs between the commits
}

type stlFile struct {
	Path, Blob string
	Shape      *stl.Shape // nil until it is measured, and when the file could not be read
	Error      string
}

// What the STL files of a review may take on the disk. The comparisons need the rest.
const largestPrints = 8 << 30

var errOutside = errors.New("outside the repository")

// gitNames runs a git command that lists names. They end with a zero byte, because Git otherwise
// puts quotes around names with letters such as ü, and they no longer end in .stl.
func gitNames(args ...string) ([]string, error) {
	cmd := exec.Command("git", args...)
	cmd.Env = append(os.Environ(), "LC_ALL=C")
	out, err := cmd.Output()
	if exit := (&exec.ExitError{}); errors.As(err, &exit) {
		if strings.Contains(string(exit.Stderr), "is outside repository") {
			return nil, errOutside
		}
		return nil, fmt.Errorf("git %s: %s", args[0], strings.TrimSpace(string(exit.Stderr)))
	}
	return strings.Split(strings.TrimSuffix(string(out), "\x00"), "\x00"), err
}

func listSTL(rev, dir string) (found []*stlFile, err error) {
	entries, err := gitNames("ls-tree", "-r", "-z", rev, "--", dir)
	for _, e := range entries { // MODE TYPE BLOB<tab>PATH
		about, path, _ := strings.Cut(e, "\t")
		if strings.EqualFold(filepath.Ext(path), ".stl") {
			found = append(found, &stlFile{Path: path, Blob: about[strings.LastIndex(about, " ")+1:]})
		}
	}
	return found, err
}

// takePrints puts the STL files of the new commit into the folder out. Only this part needs the repository.
func takePrints(r1, r2, dir, out string) (*prints, error) {
	p := &prints{Dir: dir, Base: short(r1), Head: short(r2)}
	var err error
	p.Files, err = listSTL(r2, dir)
	if errors.Is(err, errOutside) {
		p.Outside = true
		return p, nil
	}
	if err != nil {
		return nil, err
	}
	if len(p.Files) == 0 {
		before, err := listSTL(r1, dir)
		p.Before = len(before)
		return p, err
	}
	if p.Changed, err = gitNames("diff", "-z", "--name-only", "-M", r1, r2, "--", dir); err != nil {
		return nil, err
	}
	same := map[string][]*stlFile{}
	for _, f := range p.Files {
		same[f.Blob] = append(same[f.Blob], f)
	}
	var used atomic.Int64
	each(slices.Collect(maps.Values(same)), func(files []*stlFile) {
		shape, problem := kept(files[0].Blob), ""
		if shape == nil && used.Load() > largestPrints {
			problem = "the STL files are too large together"
		} else if shape == nil {
			file := filepath.Join(out, files[0].Blob)
			if err := gitShow(r2, files[0].Path, file); err != nil {
				problem = err.Error()
			} else if about, err := os.Stat(file); err == nil {
				used.Add(about.Size())
			}
		}
		for _, f := range files {
			f.Shape, f.Error = shape, problem
		}
	})
	return p, nil
}

// each runs do for every item, several at a time because Git LFS may have to load each one.
func each[T any](items []T, do func(T)) {
	var wait sync.WaitGroup
	slots := make(chan struct{}, 8)
	for _, item := range items {
		wait.Go(func() {
			slots <- struct{}{}
			defer func() { <-slots }()
			do(item)
		})
	}
	wait.Wait()
}

// measure reads the STL files that takePrints left in the folder. The shapes are kept in the cache, so that the
// next STEP file in the same review does not read them again.
func (p *prints) measure(folder string) {
	each(p.Files, func(f *stlFile) {
		if f.Shape != nil || f.Error != "" {
			return
		}
		if f.Shape = kept(f.Blob); f.Shape != nil {
			return
		}
		shape, err := stl.Read(filepath.Join(folder, f.Blob))
		if err == nil && shape.Triangles == 0 {
			err = errors.New("no triangles")
		}
		if err != nil {
			f.Error = fmt.Sprintf("%s: %v", f.Path, err)
			return
		}
		f.Shape = shape
		if err := keep(cached(f.Blob), shape); err != nil {
			fmt.Fprintln(os.Stderr, "datum: could not keep a shape for later:", err)
		}
	})
}

func cached(blob string) string {
	return filepath.Join(geomexec.New().CacheDir, "stl-1", blob+".json")
}

func kept(blob string) (shape *stl.Shape) {
	b, err := os.ReadFile(cached(blob))
	if err != nil || json.Unmarshal(b, &shape) != nil {
		return nil
	}
	return shape
}

func keep(path string, shape *stl.Shape) error {
	b, err := json.Marshal(shape)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	f, err := os.CreateTemp(filepath.Dir(path), "new-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name()) // gone already when it was renamed
	if _, err := f.Write(b); err != nil {
		f.Close()
		return err
	}
	if err := f.Close(); err != nil {
		return err
	}
	return os.Rename(f.Name(), path)
}

// printsCmd is the first half of reprintCmd. It takes everything out of the repository that the second one needs.
func printsCmd(args []string) {
	fs := flag.NewFlagSet("prints", flag.ExitOnError)
	dir := fs.String("stl", "", "directory of STL files in the repository")
	out := fs.String("out", "", "a new folder for the STL files and the list of them")
	fs.Parse(args)
	if fs.NArg() != 2 || *dir == "" || *out == "" {
		fmt.Fprintln(os.Stderr, "usage: datum prints -stl DIR -out FOLDER REV1 REV2")
		os.Exit(2)
	}
	if err := os.Mkdir(*out, 0o755); err != nil {
		fail(err)
	}
	p, err := takePrints(fs.Arg(0), fs.Arg(1), *dir, *out)
	if err == nil {
		err = writeJSON(filepath.Join(*out, "prints.json"), p)
	}
	if err != nil {
		fail(err)
	}
}

// reprintCmd answers "which printed parts do I need to make again?" between two
// commits: STL files at REV2 whose shape matches a STEP part that changed or was
// added, plus the two kinds of drift between STEP and STL that show up on the way.
func reprintCmd(args []string) {
	fs := flag.NewFlagSet("reprint", flag.ExitOnError)
	dir := fs.String("stl", "", "directory of STL files in the repository")
	folder := fs.String("prints", "", "folder that datum prints made; the STEP files are then given as files")
	from := fs.String("report", "", "use this JSON report of the same comparison instead of repeating it")
	fs.Parse(args)
	var err error
	if *folder != "" && *dir == "" && fs.NArg() == 2 {
		var p *prints
		var b []byte
		if b, err = os.ReadFile(filepath.Join(*folder, "prints.json")); err == nil {
			err = json.Unmarshal(b, &p)
		}
		if err == nil {
			err = p.list(*folder, *from, fs.Arg(0), fs.Arg(1))
		}
	} else if *folder == "" && *dir != "" && (fs.NArg() == 3 || fs.NArg() == 4) {
		r1, r2 := fs.Arg(0), fs.Arg(1)
		err = withVersions(r1, r2, fs.Arg(2), fs.Arg(fs.NArg()-1), func(base, head string) error {
			out, err := os.MkdirTemp(filepath.Dir(base), "prints-")
			if err != nil {
				return err
			}
			p, err := takePrints(r1, r2, *dir, out)
			if err != nil {
				return err
			}
			return p.list(out, *from, base, head)
		})
	} else {
		fmt.Fprintln(os.Stderr, "usage: datum reprint -stl DIR [-report FILE] REV1 REV2 PATH [PATH_AT_REV2]\n"+
			"       datum reprint -prints FOLDER [-report FILE] BASE.step HEAD.step")
		os.Exit(2)
	}
	if err != nil {
		fail(err)
	}
}

// list prints the answer. from is the report of the comparison, or empty to compare the files here.
func (p *prints) list(folder, from, base, head string) error {
	fmt.Printf("## Reprint list: %s → %s\n\n", p.Base, p.Head)
	if p.Outside {
		fmt.Printf("**No prints checked.** %s is not a folder in the repository.\n", report.Code(p.Dir))
		return nil
	}
	if len(p.Files) == 0 {
		hint := "Check the name of the folder."
		if p.Before > 0 {
			hint = fmt.Sprintf("It had %d in %s.", p.Before, p.Base)
		}
		fmt.Printf("**No prints checked.** %s holds no STL file in %s. %s\n", report.Code(p.Dir), p.Head, hint)
		return nil
	}
	var done *diff.Report
	if from != "" {
		b, err := os.ReadFile(from)
		if err != nil {
			return err
		}
		if err := json.Unmarshal(b, &done); err != nil {
			return err
		}
	}
	rep, ab, ah, err := runGraphs(base, head, "combined", time.Time{}, done)
	if err != nil {
		return err
	}

	p.measure(folder)
	stls := map[string]*stlFile{}
	var unread []string
	for _, f := range p.Files {
		if f.Shape != nil {
			stls[f.Path] = f
			continue
		}
		if len(unread) == 0 { // the others mostly fail for the same reason
			fmt.Fprintln(os.Stderr, "datum:", f.Error)
		}
		unread = append(unread, f.Path)
	}
	if len(stls) == 0 {
		fmt.Printf("**No prints checked.** None of the STL files in %s could be read (%d). They are damaged, or Git LFS could not load them.\n",
			report.Code(p.Dir), len(unread))
		return nil
	}
	changedInGit := map[string]bool{}
	for _, path := range p.Changed {
		changedInGit[path] = true
	}
	for _, path := range unread {
		delete(changedInGit, path) // whether it fits a part is not known
	}
	match := func(p *extraction.Props) []string {
		var hits []string
		for _, f := range stls {
			if p != nil && rel(f.Shape.Volume, p.Volume) <= stlVolumeTol && rel(f.Shape.Area, p.Area) <= stlAreaTol {
				hits = append(hits, f.Path)
			}
		}
		sort.Strings(hits)
		return hits
	}

	q := ah.Quantities()
	type line struct{ part, why, stls string }
	files := func(paths []string) string {
		quoted := make([]string, len(paths))
		for i, p := range paths {
			quoted[i] = report.Code(p)
		}
		return strings.Join(quoted, ", ")
	}
	var changedPrints, unchangedPrints, stale, noSTL, unknown []line
	explained := map[string]bool{}
	for _, c := range rep.Changes {
		unmatched := c.Level == "definition" && c.Category == diff.UnresolvedIdentity && ah.Defs[c.Head].Kind == "part"
		if unmatched || c.Level == "definition" && c.Category == diff.GeometryUnknown {
			why := "the shape check gave no clear answer"
			if c.TimedOut() {
				why = "the shape check ran out of time"
			}
			hits := match(ah.Defs[c.Head].Props)
			if unmatched {
				why = "more than one plausible match; needs confirmation"
				var pairs []struct{ Head string }
				b, _ := json.Marshal(c.Evidence) // a list of pairs, also when it was read from a file
				json.Unmarshal(b, &pairs)
				for _, p := range pairs {
					hits = append(hits, match(ah.Defs[p.Head].Props)...)
				}
				slices.Sort(hits)
				hits = slices.Compact(hits)
			}
			for _, p := range hits {
				explained[p] = true
			}
			unknown = append(unknown, line{report.Code(c.Name), why, files(hits)})
			continue
		}
		if c.Level != "definition" || c.Head == "" || (c.Category != diff.GeometryModified && c.Category != diff.Added) {
			continue
		}
		d := ah.Defs[c.Head]
		if d.Kind != "part" {
			continue
		}
		why := "new part"
		if c.Category == diff.GeometryModified {
			why = "shape changed"
		}
		name := fmt.Sprintf("%s (×%d)", report.Code(d.Name), q[c.Head])
		now := match(d.Props)
		for _, path := range now {
			explained[path] = true
			row := line{name, why, report.Code(path)}
			if changedInGit[path] {
				changedPrints = append(changedPrints, row)
			} else {
				unchangedPrints = append(unchangedPrints, row)
			}
		}
		var oldOnly []string
		if c.Category == diff.GeometryModified {
			for _, path := range match(ab.Defs[c.Base].Props) {
				if _, present := slices.BinarySearch(now, path); !present {
					explained[path] = true
					oldOnly = append(oldOnly, path)
				}
			}
			if len(oldOnly) > 0 {
				stale = append(stale, line{name, "Size fits the previous revision only", files(oldOnly)})
			}
		}
		if len(now) > 0 || len(oldOnly) > 0 {
			continue
		}
		noSTL = append(noSTL, line{name, why, ""})
	}
	var unexplained []string
	for p := range changedInGit {
		if p != "" && strings.EqualFold(filepath.Ext(p), ".stl") && !explained[p] {
			unexplained = append(unexplained, p)
		}
	}
	sort.Strings(unexplained)

	fmt.Printf("Candidates in %s are within %.0f%% of the STEP volume and %.0f%% of its surface area. A moved hole or a mirrored part can have the same measurements. Compare the surfaces before printing.\n\n",
		report.Code(p.Dir), stlVolumeTol*100, stlAreaTol*100)
	missing := "not printed, or the STL is missing"
	if n := len(unread); n > 0 {
		more := ""
		if n > 10 {
			more = fmt.Sprintf(" and %d more", n-10)
		}
		fmt.Printf("**%d of %d STL files could not be read.** They are damaged, or Git LFS could not load them: %s%s.\n\n",
			n, len(p.Files), files(unread[:min(n, 10)]), more)
		missing += ", or it could not be read"
	}
	table := func(title string, ls []line, col string) {
		if len(ls) == 0 {
			return
		}
		fmt.Printf("**%s**\n\n| Part | Why | %s |\n|---|---|---|\n", title, col)
		for _, l := range ls {
			fmt.Printf("| %s | %s | %s |\n", l.part, l.why, l.stls)
		}
		fmt.Println()
	}
	table("Changed STL files to review", changedPrints, "STL")
	table("Unchanged STL files to verify", unchangedPrints, "STL, unchanged")
	table("Possible outdated prints", stale, "STL")
	table("Changed parts with no matching STL ("+missing+")", noSTL, "STL")
	table("Not known (the part may or may not have changed)", unknown, "STL")
	if len(unexplained) > 0 {
		fmt.Printf("**STL files changed in git with no matching part change in the STEP** (re-exported only, or the STEP was not updated)\n\n")
		for _, p := range unexplained {
			fmt.Printf("- %s\n", report.Code(p))
		}
		fmt.Println()
	}
	if len(changedPrints)+len(unchangedPrints)+len(stale)+len(noSTL)+len(unknown)+len(unexplained) == 0 {
		fmt.Println("No print to make again was found.")
	}
	return nil
}

func rel(a, b float64) float64 {
	m := math.Max(math.Abs(a), math.Abs(b))
	if m == 0 {
		return 0
	}
	return math.Abs(a-b) / m
}
