package server

import "time"

type taskProgress struct {
	Done, Skipped                          int
	Phase                                  string
	SingleFile                             bool
	Size, Verified, Processed, Work, Bytes int64
	Reused                                 int64
	Rate                                   float64
}

func (j *work) phase(phase string) {
	j.stats.Phase = phase
	j.report()
}

func (s *Server) withTaskProgress(rows []object) []object {
	q := &s.tasks
	q.mu.Lock()
	defer q.mu.Unlock()
	for _, row := range rows {
		id := row["id"].(string)
		if row["state"] == "queued" {
			reason := q.waiting[id]
			if reason == "" {
				reason = "capacity"
			}
			row["waiting"] = reason
		}
		if slot := q.running[id]; slot != nil && row["state"] == "running" {
			p := slot.progress
			row["bytes"], row["done"], row["skipped"] = p.Bytes, p.Done, p.Skipped
			row["phase"], row["size"], row["verified"] = p.Phase, p.Size, p.Verified
			row["processed"], row["work"], row["rate"] = p.Processed, p.Work, p.Rate
			row["reused"] = p.Reused
			if p.Phase == "verifying" && p.SingleFile {
				row["verifying"] = "original"
				if p.Verified >= p.Size {
					row["verifying"] = "copy"
				}
			}
		}
	}
	return rows
}

func (j *work) report() {
	j.stats.Bytes, j.stats.Done, j.stats.Skipped = j.bytes, j.done, j.skipped
	if d := time.Since(j.started); d > 0 {
		j.stats.Rate = float64(j.stats.Processed) / d.Seconds()
	}
	q := &j.s.tasks
	q.mu.Lock()
	defer q.mu.Unlock()
	if slot := q.running[j.id]; slot != nil {
		slot.progress = j.stats
	}
}
