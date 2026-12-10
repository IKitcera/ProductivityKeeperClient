import { Injectable } from '@angular/core';
import { HttpRequest, HttpHandler, HttpEvent, HttpInterceptor, HttpContextToken } from '@angular/common/http';
import {EMPTY, Observable, throwError} from 'rxjs';
import { catchError } from 'rxjs/operators';
import {AuthService} from "./authServices";
import {ToastrService} from "ngx-toastr";

/** set on background requests (offline sync) whose failures are expected and must not toast */
export const SILENT_HTTP_ERRORS = new HttpContextToken<boolean>(() => false);

@Injectable()
export class ErrorInterceptor implements HttpInterceptor {
  constructor(private authService: AuthService, private toastr: ToastrService) { }

  intercept(request: HttpRequest<any>, next: HttpHandler): Observable<HttpEvent<any>> {
    return next.handle(request).pipe(catchError(err => {
      if ([401, 403].includes(err.status) && this.authService.isAuthorized()) {
        // auto logout if 401 or 403 response returned from api
        return this.authService.refreshToken();
      }

      if (request.context.get(SILENT_HTTP_ERRORS)) {
        return throwError(() => err);
      }

      this.toastr.error(err.error?.message ?? 'Unknown error');
      return throwError(err.error);
    }))
  }
}
