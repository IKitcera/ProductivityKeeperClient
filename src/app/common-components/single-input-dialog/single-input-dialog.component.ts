import {AfterViewInit, Component, ElementRef, Inject, OnInit, ViewChild} from '@angular/core';
import {MAT_DIALOG_DATA, MatDialogRef} from "@angular/material/dialog";

@Component({
  selector: 'app-single-input-dialog',
  templateUrl: './single-input-dialog.component.html',
  styleUrls: ['./single-input-dialog.component.css'],
  standalone: false
})
export class SingleInputDialogComponent implements OnInit, AfterViewInit {

  input: string;

  @ViewChild('taskInput') taskInput: ElementRef<HTMLInputElement>;

  constructor(@Inject(MAT_DIALOG_DATA) public data: {
                label: string,
                text: string,
              },
              public matDialogRef: MatDialogRef<SingleInputDialogComponent>) {
    this.input = this.data.text || '';
  }

  ngOnInit(): void {
  }

  ngAfterViewInit(): void {
    // MatDialog's own focus-trap timing (tied to the enter animation) doesn't
    // always land on this input, so grab focus directly once the view is ready.
    setTimeout(() => this.taskInput?.nativeElement.focus());
  }

  close() {
    this.matDialogRef.close(this.input);
  }

}
